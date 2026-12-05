import { GSTIN_RE } from "@/lib/validation/india";
import { parseDate, parseMoneyToPaise } from "./parse-utils";
import type { Field, InvoiceFields, ItemFields } from "./types";

/**
 * Deterministic field extraction from RECOGNIZED TEXT (never from pixels). Rule-based, line oriented.
 * It reads what is printed; it does not guess missing values, and per-field confidence is a heuristic
 * (label match + format match), not a statistical score.
 */
export const EXTRACTOR_ID = "rules-v1";
const none = <T,>(): Field<T> => ({ value: null, confidence: 0 });
const found = <T,>(value: T, confidence: number, page: number, line: number, raw?: string): Field<T> => ({
  value, confidence, page, line, raw,
});
type L = { t: string; page: number; line: number };
/** A line and, for scans where two columns ran together (3+ spaces), each column segment, segments first. */
const parts = (l: L): string[] => {
  const seg = l.t.split(/\s{3,}/).map((x) => x.trim()).filter(Boolean);
  return seg.length > 1 ? [...seg, l.t] : [l.t];
};

const AMT = String.raw`(?:₹|rs\.?|inr)?\s*([\d,]+(?:\.\d{1,2})?)`;
const labelAmount = (lines: L[], label: RegExp): Field<number> => {
  const re = new RegExp(`(?:${label.source})[^\\d₹]{0,25}${AMT}\\s*$`, "i");
  for (const l of lines) {
    for (const t of parts(l)) {
      const m = re.exec(t);
      const v = m && parseMoneyToPaise(m[1]);
      if (v != null) return found(v, 0.85, l.page, l.line, l.t);
    }
  }
  return none();
};
const labelText = (lines: L[], label: RegExp, conf = 0.8): Field<string> => {
  const re = new RegExp(`(?:${label.source})\\s*(?:no\\.?|number|#)?\\s*[:\\-#.]*\\s*(.+)$`, "i");
  for (const l of lines) {
    for (const t of parts(l)) {
      const m = re.exec(t);
      if (m && m[1].trim()) return found(m[1].trim().slice(0, 120), conf, l.page, l.line, l.t);
    }
  }
  return none();
};
const labelDate = (lines: L[], label: RegExp): Field<string> => {
  for (const l of lines) {
    const m = new RegExp(`(?:${label.source})[^\\d]{0,20}([\\dA-Za-z./ -]{6,14})`, "i").exec(l.t);
    const d = m && parseDate(m[1]);
    if (d) return found(d, 0.85, l.page, l.line, l.t);
  }
  return none();
};

const BUYER_LABEL = /\b(bill(?:ed)?\s*to|buyer|ship(?:ped)?\s*to|consignee|customer|recipient|sold\s*to)\b/i;
const NOISE_NAME = /^(gstin|gst|pan|tax invoice|invoice|original|duplicate|date|address|state|ph|phone|email|mobile)\b/i;
/** Field labels that are never a party name ("Bill No: …", "Due Date: …", table headers). Matched OCR-tolerantly. */
const LABEL_LINE = /^(?:tax\s*invoice|invoice|inv\b|bill\s*no|bill\s*of|due\s*date|invoice\s*date|dated?\b|p\.?o\.?\b|order|payment|terms|description|particulars|hsn|sac|qty|quantity|rate|taxable|sub\s*-?total|total|grand|cgst|sgst|utgst|igst|amount|place\s*of\s*supply|state\s*code)/i;
/** Undo the commonest OCR look-alike swaps for label matching only (never for values). */
const ocrFold = (t: string) => t.toLowerCase().replace(/0/g, "o").replace(/1/g, "l").replace(/5/g, "s").replace(/8/g, "b");

function partyBlocks(lines: L[]) {
  const bi = lines.findIndex((l) => BUYER_LABEL.test(l.t) || BUYER_LABEL.test(ocrFold(l.t)));
  const ok = (seg: string) => {
    const t = seg.replace(BUYER_LABEL, "").replace(/^[\s:\-]+/, "");
    const f = ocrFold(t);
    const letters = (t.match(/[A-Za-z]/g) ?? []).length;
    return t.length > 2 && /[A-Za-z]{3}/.test(t) && letters >= t.replace(/\s/g, "").length * 0.6 && !NOISE_NAME.test(t) && !NOISE_NAME.test(f) && !LABEL_LINE.test(f) && !GSTIN_ANY.test(t);
  };
  // A scanned two-column layout arrives as one line with wide gaps: judge each column segment on its own.
  const nameAfter = (from: number, to: number): L | undefined => {
    for (const l of lines.slice(from, to)) {
      const seg = l.t.split(/\s{3,}/).find(ok);
      if (seg) return seg === l.t ? l : { ...l, t: seg };
    }
    return undefined;
  };
  return { bi, nameAfter };
}
const GSTIN_ANY = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const cleanName = (t: string) =>
  t.replace(BUYER_LABEL, "").replace(/^(?:name)?[\s:\-]+/i, "").replace(/\s{2,}.*$/, "").trim().slice(0, 120);

function parseItems(lines: L[]): ItemFields[] {
  const out: ItemFields[] = [];
  // Item region: after a header mentioning description + (qty|quantity|rate), until totals.
  const h = lines.findIndex((l) => /description|particulars|item/i.test(l.t) && /(qty|quantity|rate|amount)/i.test(l.t));
  if (h < 0) return out;
  for (const l of lines.slice(h + 1)) {
    if (/^(sub\s*-?total|total|taxable|cgst|sgst|igst|grand|amount in words)/i.test(l.t)) break;
    const toks = l.t.split(/\s+/);
    const nums: { v: string; i: number }[] = [];
    toks.forEach((t, i) => {
      if (/^[\d,]+(\.\d+)?$/.test(t)) nums.push({ v: t, i });
    });
    if (nums.length < 3) continue; // need at least qty, rate, amount
    const hsnTok = nums.find((n) => /^\d{4}(\d{2}|\d{4})?$/.test(n.v) && n.i > 0 && !n.v.includes(","));
    const rest = nums.filter((n) => n !== hsnTok);
    const money = rest.slice(-3);
    if (money.length < 3) continue;
    const [q, r, a] = money; // qty, rate, amount (left to right)
    const first = toks.findIndex((t) => /^[A-Za-z]/.test(t));
    const stop = Math.min(...[hsnTok?.i, q.i].filter((x): x is number => x !== undefined && x > first));
    const desc = toks.slice(first, stop).join(" ").trim();
    const unitTok = toks[q.i + 1] && /^[A-Za-z]{1,6}\.?$/.test(toks[q.i + 1]) ? toks[q.i + 1] : null;
    const rate = parseMoneyToPaise(r.v), amt = parseMoneyToPaise(a.v);
    const rateM = /(\d{1,2}(?:\.\d+)?)\s*%/.exec(l.t);
    const f = <T,>(v: T | null, c: number): Field<T> => (v === null ? none() : found(v, c, l.page, l.line, l.t));
    out.push({
      description: f(desc || null, 0.6),
      hsn: f(hsnTok?.v ?? null, 0.6),
      quantity: f(/^\d+(\.\d{1,3})?$/.test(q.v) ? q.v : null, 0.6),
      unit: f(unitTok, 0.5),
      unitPricePaise: f(rate, 0.6),
      discountPaise: none(),
      taxablePaise: f(amt, 0.55),
      taxRateBp: f(rateM ? Math.round(parseFloat(rateM[1]) * 100) : null, 0.6),
      lineTotalPaise: none(),
    });
  }
  return out;
}

export function extractInvoiceFields(pages: { pageNo: number; text: string }[]): InvoiceFields {
  const lines: L[] = pages.flatMap((p) =>
    p.text.split(/\r?\n/).map((t, i) => ({ t: t.trim(), page: p.pageNo, line: i + 1 })).filter((l) => l.t),
  );
  const { bi, nameAfter } = partyBlocks(lines);
  const gst = lines.flatMap((l, idx) => [...l.t.matchAll(GSTIN_ANY)].map((m) => ({ g: m[0], l, idx })));
  const valid = gst.filter((x) => GSTIN_RE.test(x.g));
  let sellerG = none<string>(), buyerG = none<string>();
  if (valid.length) {
    const sel = bi >= 0 ? valid.find((x) => x.idx < bi) : valid[0];
    const buy = bi >= 0 ? valid.find((x) => x.idx >= bi) : valid.find((x) => x.g !== valid[0].g);
    const c = bi >= 0 ? 0.85 : 0.55; // without a "Bill to" label the seller/buyer split is positional only
    if (sel) sellerG = found(sel.g, c, sel.l.page, sel.l.line, sel.l.t);
    if (buy && buy.g !== sel?.g) buyerG = found(buy.g, c, buy.l.page, buy.l.line, buy.l.t);
  }
  // Seller name: explicit label first, else first plausible line above the buyer block.
  let sellerName = labelText(lines, /(?:sold by|seller|supplier|from)/i, 0.75);
  if (!sellerName.value) {
    const l = nameAfter(0, bi >= 0 ? bi : Math.min(lines.length, 6));
    if (l) sellerName = found(cleanName(l.t), 0.5, l.page, l.line, l.t);
  }
  let buyerName = none<string>();
  if (bi >= 0) {
    const inline = cleanName(lines[bi].t);
    const l = inline.length > 2 && !GSTIN_ANY.test(inline) && !/^(gstin|address)/i.test(inline) ? lines[bi] : nameAfter(bi + 1, bi + 6);
    if (l) buyerName = found(l === lines[bi] ? inline : cleanName(l.t), 0.7, l.page, l.line, l.t);
  }
  const invNo = labelText(lines, /invoice\s*(?:no\.?|number|#)|inv\s*(?:no\.?|#)|bill\s*no\.?/i, 0.85);
  if (invNo.value) invNo.value = invNo.value.split(/\s{2,}|\s+(?:invoice\s+|bill\s+)?(?:date|dated)\b|\s+invoice\b/i)[0].trim();
  const items = parseItems(lines);
  return {
    sellerName, sellerGstin: sellerG, buyerName, buyerGstin: buyerG,
    invoiceNumber: invNo,
    invoiceDate: labelDate(lines, /invoice\s*date|date\s*of\s*invoice|dated|date/i),
    dueDate: labelDate(lines, /due\s*date|payment\s*due|pay\s*by/i),
    poReference: labelText(lines, /p\.?o\.?\s*(?:no\.?|number|ref(?:erence)?)|purchase\s*order|order\s*ref(?:erence)?/i, 0.75),
    paymentTerms: labelText(lines, /payment\s*terms?|terms\s*of\s*payment|terms/i, 0.7),
    items,
    taxableValuePaise: labelAmount(lines, /taxable\s*(?:value|amount)|sub\s*-?\s*total/i),
    cgstPaise: labelAmount(lines, /cgst(?:\s*@?\s*[\d.]+\s*%)?/i),
    sgstPaise: labelAmount(lines, /(?:sgst|utgst)(?:\s*@?\s*[\d.]+\s*%)?/i),
    igstPaise: labelAmount(lines, /igst(?:\s*@?\s*[\d.]+\s*%)?/i),
    otherChargesPaise: labelAmount(lines, /other\s*charges?|freight|packing|round\s*-?\s*off/i),
    totalPaise: labelAmount(lines, /grand\s*total|total\s*(?:invoice\s*)?(?:value|amount)|net\s*payable|invoice\s*total|total\s*payable|^total/i),
  };
}
