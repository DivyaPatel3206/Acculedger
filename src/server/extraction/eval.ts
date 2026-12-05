/**
 * Field-level evaluation of invoice extraction. Pure; no network, no database.
 *
 * The point (from the document-AI literature: SROIE, Huang et al. 2019, doi:10.1109/ICDAR.2019.00244; DocILE,
 * Šimsa et al. 2023, doi:10.1007/978-3-031-41679-8_9) is that an extractor change is judged by numbers on a fixed,
 * labelled set, not by eye. The same scorer runs on public benchmarks (via the adapters below) and on a business's
 * own labelled Indian GST invoices, which no public benchmark covers.
 *
 * Scoring per field, per document (standard key-information-extraction counting):
 *   gold present, prediction equal (after normalisation)  → TP
 *   gold present, prediction missing                       → FN
 *   gold present, prediction different                     → FP + FN
 *   gold absent,  prediction present                       → FP
 * Precision = TP/(TP+FP), recall = TP/(TP+FN), F1 their harmonic mean; micro-averaged across fields.
 * Amounts match within ₹1 (100 paise); names match after case-folding and dropping punctuation and legal suffixes.
 */
import { extractInvoiceFields } from "./invoice-parser";
import { parseDate, parseMoneyToPaise } from "./parse-utils";
import { toReviewed, type Reviewed } from "./reviewed";
import { gstinCheckChar } from "@/lib/validation/india";

export const EVAL_FIELDS = [
  "invoiceNumber", "invoiceDate", "dueDate", "sellerName", "sellerGstin", "buyerName", "buyerGstin",
  "taxableValuePaise", "cgstPaise", "sgstPaise", "igstPaise", "totalPaise",
] as const;
export type EvalField = (typeof EVAL_FIELDS)[number];
export type Gold = Partial<Record<EvalField, string | number | null>> & { lineTotalsPaise?: number[] };
export type EvalDoc = { id: string; source: string; pages: { pageNo: number; text: string }[]; gold: Gold };
export type Counts = { tp: number; fp: number; fn: number };
export type Score = Counts & { precision: number | null; recall: number | null; f1: number | null };
export type Mismatch = { doc: string; field: string; gold: string | null; predicted: string | null };
export type Report = { extractor: string; documents: number; fields: Record<string, Score>; micro: Score; bySource: Record<string, Score>; lineItems: Score; mismatches: Mismatch[] };

const AMOUNT = new Set<EvalField>(["taxableValuePaise", "cgstPaise", "sgstPaise", "igstPaise", "totalPaise"]);
const NAME = new Set<EvalField>(["sellerName", "buyerName"]);
const SUFFIX = /\b(pvt|private|ltd|limited|llp|inc|co|company|corp|corporation|and|the|m\/s|ms)\b/g;

export function normalise(field: EvalField, v: string | number | null | undefined): string | null {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  if (AMOUNT.has(field)) return String(typeof v === "number" ? Math.round(v) : (parseMoneyToPaise(s) ?? s));
  if (field === "invoiceDate" || field === "dueDate") return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : (parseDate(s) ?? s);
  if (field === "sellerGstin" || field === "buyerGstin") return s.toUpperCase().replace(/\s/g, "");
  if (field === "invoiceNumber") return s.toUpperCase().replace(/\s+/g, "");
  if (NAME.has(field)) return s.toLowerCase().replace(/[.,&()'"/-]/g, " ").replace(SUFFIX, " ").replace(/\s+/g, " ").trim() || null;
  return s;
}
const equal = (f: EvalField, a: string, b: string) => (AMOUNT.has(f) ? Math.abs(Number(a) - Number(b)) <= 100 : a === b);

const score = (c: Counts): Score => {
  const p = c.tp + c.fp ? c.tp / (c.tp + c.fp) : null, r = c.tp + c.fn ? c.tp / (c.tp + c.fn) : null;
  const f1 = p != null && r != null && p + r > 0 ? (2 * p * r) / (p + r) : p === 0 || r === 0 ? 0 : null;
  const k = (x: number | null) => (x == null ? null : Math.round(x * 1000) / 1000);
  return { ...c, precision: k(p), recall: k(r), f1: k(f1) };
};
const addTo = (m: Record<string, Counts>, k: string, d: Partial<Counts>) => {
  const c = (m[k] ??= { tp: 0, fp: 0, fn: 0 });
  c.tp += d.tp ?? 0; c.fp += d.fp ?? 0; c.fn += d.fn ?? 0;
};

/** Compare one prediction with its gold labels. */
export function compare(doc: string, pred: Reviewed, gold: Gold, sink?: Mismatch[]): Record<string, Counts> {
  const out: Record<string, Counts> = {};
  for (const f of EVAL_FIELDS) {
    if (!(f in gold)) continue; // field not annotated in this dataset: not scored either way
    const g = normalise(f, gold[f]), p = normalise(f, pred[f] as string | number | null);
    if (g && p && equal(f, g, p)) addTo(out, f, { tp: 1 });
    else {
      if (g) addTo(out, f, { fn: 1 });
      if (p) addTo(out, f, { fp: 1 });
      if (g || p) sink?.push({ doc, field: f, gold: g, predicted: p });
      if (!g && !p) addTo(out, f, {});
    }
  }
  if (gold.lineTotalsPaise) {
    // Line items as a multiset of line totals (±₹1): order-free, so a missed row costs one FN, not a cascade.
    const predTotals = pred.items.map((i) => (i.taxablePaise ?? 0) + Math.round(((i.taxablePaise ?? 0) * (i.taxRateBp ?? 0)) / 10000));
    const predTaxable = pred.items.map((i) => i.taxablePaise ?? 0);
    const left = [...gold.lineTotalsPaise];
    let tp = 0;
    predTotals.forEach((t, k) => {
      const j = left.findIndex((g) => Math.abs(g - t) <= 100 || Math.abs(g - predTaxable[k]) <= 100);
      if (j >= 0) { tp++; left.splice(j, 1); }
    });
    addTo(out, "lineItems", { tp, fp: pred.items.length - tp, fn: left.length });
  }
  return out;
}

export function evaluate(docs: readonly EvalDoc[], extract: (pages: EvalDoc["pages"]) => Reviewed = (p) => toReviewed(extractInvoiceFields(p)), extractor = "rules-v1"): Report {
  const fields: Record<string, Counts> = {}, bySource: Record<string, Counts> = {}, mismatches: Mismatch[] = [];
  for (const d of docs) {
    const c = compare(d.id, extract(d.pages), d.gold, mismatches);
    for (const [k, v] of Object.entries(c)) {
      addTo(fields, k, v);
      if (k !== "lineItems") addTo(bySource, d.source, v);
    }
  }
  const { lineItems = { tp: 0, fp: 0, fn: 0 }, ...header } = fields;
  const micro = Object.values(header).reduce((a, c) => ({ tp: a.tp + c.tp, fp: a.fp + c.fp, fn: a.fn + c.fn }), { tp: 0, fp: 0, fn: 0 });
  return {
    extractor, documents: docs.length,
    fields: Object.fromEntries(EVAL_FIELDS.filter((f) => header[f]).map((f) => [f, score(header[f])])),
    micro: score(micro), bySource: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, score(v)])),
    lineItems: score(lineItems), mismatches,
  };
}

export function formatReport(r: Report): string {
  const pct = (x: number | null) => (x == null ? "  n/a" : `${(x * 100).toFixed(1).padStart(5)}`);
  const row = (k: string, s: Score) => `${k.padEnd(20)} ${pct(s.precision)}  ${pct(s.recall)}  ${pct(s.f1)}   ${String(s.tp).padStart(4)} ${String(s.fp).padStart(4)} ${String(s.fn).padStart(4)}`;
  return [
    `Extractor ${r.extractor} on ${r.documents} documents`,
    `${"field".padEnd(20)}  prec%   rec%    F1%     TP   FP   FN`,
    ...Object.entries(r.fields).map(([k, s]) => row(k, s)),
    row("ALL header fields", r.micro),
    ...(r.lineItems.tp + r.lineItems.fp + r.lineItems.fn ? [row("line items", r.lineItems)] : []),
    "",
    ...Object.entries(r.bySource).map(([k, s]) => row(`source: ${k}`, s)),
  ].join("\n");
}

// ───────────── dataset adapters ─────────────

/**
 * SROIE task 3 (Huang et al. 2019): per receipt, an OCR box file ("x1,y1,…,x4,y4,TEXT" per line) and a key file
 * {"company","date","address","total"}. Only company → sellerName, date → invoiceDate and total → totalPaise map onto
 * AccuLedger's fields; the address is not scored. Receipts carry no GSTIN or tax split, so those fields are left
 * unannotated (not scored), never counted as misses.
 */
export function fromSroie(id: string, boxText: string, keyJson: string): EvalDoc {
  const text = boxText.split(/\r?\n/).map((l) => l.split(",").slice(8).join(",").trim()).filter(Boolean).join("\n");
  const k = JSON.parse(keyJson) as { company?: string; date?: string; total?: string };
  return {
    id, source: "sroie", pages: [{ pageNo: 1, text }],
    gold: { sellerName: k.company ?? null, invoiceDate: k.date ? (parseDate(k.date) ?? k.date) : null, totalPaise: k.total ? parseMoneyToPaise(k.total) : null },
  };
}

/**
 * DocILE KILE annotations (Šimsa et al. 2023): `field_extractions` entries carry a `fieldtype` and `text`. The map
 * below follows DocILE's published field types; check it against the dataset version you download, and pass the
 * page text from DocILE's OCR (or your own OCR of its PDFs) as `pages`. Unmapped field types are ignored.
 */
export const DOCILE_MAP: Partial<Record<string, EvalField>> = {
  document_id: "invoiceNumber", date_issue: "invoiceDate", date_due: "dueDate",
  vendor_name: "sellerName", vendor_tax_id: "sellerGstin", customer_billing_name: "buyerName", customer_tax_id: "buyerGstin",
  amount_total_net: "taxableValuePaise", amount_total_gross: "totalPaise",
};
export function fromDocile(id: string, pages: EvalDoc["pages"], annotation: { field_extractions?: { fieldtype: string; text?: string }[] }): EvalDoc {
  const gold: Gold = {};
  for (const fe of annotation.field_extractions ?? []) {
    const f = DOCILE_MAP[fe.fieldtype];
    if (!f || gold[f] != null) continue;
    gold[f] = AMOUNT.has(f) ? parseMoneyToPaise(fe.text ?? "") : (fe.text ?? null);
  }
  return { id, source: "docile", pages, gold };
}

// ───────────── synthetic Indian GST invoices ─────────────

/**
 * Deterministic synthetic GST invoices (layouts, label wording, date formats, intra- vs inter-state tax) for a
 * quick local benchmark until a labelled set of real invoices exists. Synthetic text is easier than real scans: use it
 * to catch regressions, not to claim accuracy.
 */
export function syntheticGstInvoices(n: number, seed = 7, opts: { noise?: number } = {}): EvalDoc[] {
  const noise = Math.max(0, Math.min(1, opts.noise ?? 0));
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const SELLERS = ["Shree Ganesh Traders", "Patel Textiles Pvt Ltd", "Surat Synthetics LLP", "Om Sai Hardware", "Kaveri Agro Foods", "Nirmal Electricals"];
  const BUYERS = ["Mehta Retail Stores", "Bharat Fabrics Ltd", "Anand Distributors", "Royal Home Needs", "Gujarat Packaging Co"];
  const STATES = ["24", "27", "29", "33", "07"];
  const ITEMS = [["Cotton fabric", "5208", 500], ["Polyester yarn", "5402", 1200], ["LED bulb 9W", "8539", 1200], ["Steel hinges", "8302", 1800], ["Basmati rice", "1006", 500], ["Packing cartons", "4819", 1200]] as const;
  const gstin = (st: string) => {
    const L = () => String.fromCharCode(65 + Math.floor(rnd() * 26));
    const first14 = `${st}${L()}${L()}${L()}${L()}${L()}${String(1000 + Math.floor(rnd() * 9000))}${L()}1Z`;
    return first14 + gstinCheckChar(first14);
  };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const fmtDate = (iso: string, style: number) => {
    const [y, m, d] = iso.split("-");
    return style === 0 ? `${d}/${m}/${y}` : style === 1 ? `${d}-${MONTHS[Number(m) - 1]}-${y}` : `${d}.${m}.${y}`;
  };
  const money = (p: number) => {
    const r = (p / 100).toFixed(2), [i, f] = r.split(".");
    const last3 = i.slice(-3), rest = i.slice(0, -3);
    return `${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},` : ""}${last3}.${f}`;
  };
  const docs: EvalDoc[] = [];
  for (let k = 0; k < n; k++) {
    const sSt = pick(STATES), inter = rnd() < 0.35, bSt = inter ? pick(STATES.filter((x) => x !== sSt)) : sSt;
    const seller = pick(SELLERS), buyer = pick(BUYERS), sg = gstin(sSt), bg = gstin(bSt);
    const issue = new Date(Date.UTC(2026, Math.floor(rnd() * 10), 1 + Math.floor(rnd() * 27)));
    const due = new Date(issue.getTime() + (15 + Math.floor(rnd() * 4) * 15) * 86_400_000);
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const ds = Math.floor(rnd() * 3);
    const no = `${pick(["INV", "GST", "ST", "SI"])}/${pick(["25-26", "26-27"])}/${String(100 + k).padStart(4, "0")}`;
    const lines = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => {
      const [desc, hsn, bp] = pick(ITEMS);
      const qty = 1 + Math.floor(rnd() * 40), price = (50 + Math.floor(rnd() * 950)) * 100;
      const taxable = qty * price;
      return { desc, hsn, bp, qty, price, taxable, total: taxable + Math.round((taxable * bp) / 10000) };
    });
    const taxable = lines.reduce((a, l) => a + l.taxable, 0);
    const tax = lines.reduce((a, l) => a + Math.round((l.taxable * l.bp) / 10000), 0);
    const half = Math.floor(tax / 2);
    const [cg, sgst, ig] = inter ? [0, 0, tax] : [half, tax - half, 0];
    const total = taxable + tax;
    const noLabel = pick(["Invoice No:", "Invoice Number:", "Inv No.", "Bill No:"]);
    const text: string[] = [
      "TAX INVOICE",
      seller,
      `GSTIN: ${sg}`,
      `${noLabel} ${no}`,
      `Invoice Date: ${fmtDate(iso(issue), ds)}`,
      `Due Date: ${fmtDate(iso(due), ds)}`,
      "Bill To:",
      buyer,
      `GSTIN: ${bg}`,
      "Description  HSN  Qty  Rate  Taxable  GST%",
      ...lines.map((l) => `${l.desc}  ${l.hsn}  ${l.qty}  ${money(l.price)}  ${money(l.taxable)}  ${l.bp / 100}%`),
      `Taxable Value: ${money(taxable)}`,
      ...(inter ? [`IGST: ${money(ig)}`] : [`CGST: ${money(cg)}`, `SGST: ${money(sgst)}`]),
      `Grand Total: ₹${money(total)}`,
    ];
    docs.push({
      id: `synthetic-${k + 1}`, source: noise ? `synthetic-gst-noise-${noise}` : "synthetic-gst", pages: [{ pageNo: 1, text: degrade(text, noise, rnd).join("\n") }],
      gold: {
        invoiceNumber: no, invoiceDate: iso(issue), dueDate: iso(due), sellerName: seller, sellerGstin: sg, buyerName: buyer, buyerGstin: bg,
        taxableValuePaise: taxable, cgstPaise: cg || null, sgstPaise: sgst || null, igstPaise: ig || null, totalPaise: total,
        lineTotalsPaise: lines.map((l) => l.total),
      },
    });
  }
  return docs;
}

/**
 * Typical OCR damage, applied with probability `noise` per line: a look-alike character swap (O↔0, l↔1, S↔5, B↔8),
 * two lines run together as columns, or a lower-cased label. Gold labels stay the truth, so damage that destroys a
 * value (a swapped GSTIN character) is a real miss, as it would be on a scan.
 */
function degrade(lines: string[], noise: number, rnd: () => number): string[] {
  if (!noise) return lines;
  const SWAP: Record<string, string> = { O: "0", "0": "O", l: "1", "1": "l", S: "5", "5": "S", B: "8", "8": "B" };
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let l = lines[i];
    if (rnd() < noise) {
      const kind = Math.floor(rnd() * 3);
      if (kind === 0) {
        const idx = [...l].map((c, j) => (SWAP[c] ? j : -1)).filter((j) => j >= 0);
        if (idx.length) { const j = idx[Math.floor(rnd() * idx.length)]; l = l.slice(0, j) + SWAP[l[j]] + l.slice(j + 1); }
      } else if (kind === 1 && i + 1 < lines.length) {
        l = `${l}     ${lines[++i]}`;
      } else {
        l = l.replace(/^[A-Za-z ]+:/, (m) => m.toLowerCase());
      }
    }
    out.push(l);
  }
  return out;
}

/** JSON Lines: one EvalDoc per line ({"id","source","pages":[{"pageNo","text"}],"gold":{…}}). */
export function parseJsonl(text: string): EvalDoc[] {
  return text.split(/\r?\n/).filter((l) => l.trim()).map((l, i) => {
    const d = JSON.parse(l) as EvalDoc;
    if (!d.id || !Array.isArray(d.pages) || typeof d.gold !== "object") throw new Error(`Line ${i + 1}: expected {id, pages, gold}`);
    return { ...d, source: d.source || "jsonl" };
  });
}
