/**
 * Bank statement import (Day 9). Pure: reads the CSV that Indian banks let you download, and suggests which open
 * invoice each credit (money in) or debit (money out) pays. Nothing here records a payment: a person accepts each
 * suggestion, and the accepted match goes through the normal payment rules (recordPaymentTx).
 */

export type StatementLine = { lineNo: number; txnDate: string; description: string; reference: string | null; amountPaise: number; balancePaise: number | null };
export type ParseResult = { lines: StatementLine[]; skipped: { lineNo: number; reason: string }[]; columns: Record<string, string> };

// ───────────── CSV ─────────────
/** RFC 4180-ish: quotes, doubled quotes, commas and newlines inside quotes; \r\n or \n. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ""; let q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some((x) => x !== ""));
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** Indian statements are day-first: 05/11/2026, 05-11-26, 05 Nov 2026, 05-Nov-2026; ISO 2026-11-05 also accepted. */
export function parseDate(v: string): string | null {
  const t = v.trim();
  let y: number, m: number, d: number;
  let mt = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (mt) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else if ((mt = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t))) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
  else if ((mt = /^(\d{1,2})[\s/-]([A-Za-z]{3})[A-Za-z]*[\s/-](\d{2}|\d{4})$/.exec(t))) { d = +mt[1]; m = MONTHS[mt[2].toLowerCase()] ?? 0; y = +mt[3]; }
  else return null;
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (!m || dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** "1,23,456.78", "₹ 500", "(1,000.00)", "500.00 Dr" → paise; blank → null. */
export function parseAmount(v: string): { paise: number; sign: 1 | -1 | 0 } | null {
  let t = v.replace(/[₹,\s]|INR|Rs\.?/gi, "");
  if (!t || t === "-" || t === "0" || /^0+(\.0+)?$/.test(t)) return null;
  let sign: 1 | -1 | 0 = 0;
  if (/^\(.*\)$/.test(t)) { sign = -1; t = t.slice(1, -1); }
  const crdr = /(cr|dr)$/i.exec(t);
  if (crdr) { sign = crdr[1].toLowerCase() === "cr" ? 1 : -1; t = t.slice(0, -2); }
  if (t.startsWith("-")) { sign = -1; t = t.slice(1); } else if (t.startsWith("+")) { sign = 1; t = t.slice(1); }
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [r, p = ""] = t.split(".");
  return { paise: Number(r) * 100 + Number((p + "00").slice(0, 2)), sign };
}

const HEAD: Record<string, RegExp> = {
  date: /^(txn |transaction |tran )?date$|^date$|^value dt$/i,
  description: /narration|description|particulars|remarks|details/i,
  reference: /chq|cheque|ref(erence)?( no\.?)?|utr/i,
  debit: /withdrawal|debit|dr\b|paid out/i,
  credit: /deposit|credit|cr\b|paid in/i,
  amount: /^amount( \(inr\))?$|^txn amount$|^transaction amount$/i,
  type: /^(dr ?\/ ?cr|cr ?\/ ?dr|type)$/i,
  balance: /balance/i,
};

/** Find the header row (banks put account details above it) and map the columns. */
function findHeader(rows: string[][]): { at: number; col: Record<string, number> } | null {
  for (let at = 0; at < Math.min(rows.length, 30); at++) {
    const col: Record<string, number> = {};
    rows[at].forEach((h, i) => {
      const name = h.toLowerCase().replace(/\s+/g, " ").trim();
      for (const k of ["date", "balance", "type", "amount", "debit", "credit", "reference", "description"] as const) {
        if (col[k] === undefined && HEAD[k].test(name) && !Object.values(col).includes(i)) { col[k] = i; break; }
      }
    });
    if (col.date !== undefined && col.description !== undefined && (col.amount !== undefined || col.debit !== undefined || col.credit !== undefined)) return { at, col };
  }
  return null;
}

export const MAX_LINES = 5000;

export function parseStatement(text: string): ParseResult {
  const rows = parseCsv(text);
  const h = findHeader(rows);
  if (!h) throw new Error("Could not find the column headings. The file needs a date, a description and either debit/credit or amount columns.");
  const { at, col } = h;
  const lines: StatementLine[] = [], skipped: ParseResult["skipped"] = [];
  for (let i = at + 1; i < rows.length; i++) {
    const r = rows[i], lineNo = i + 1;
    const date = parseDate(r[col.date] ?? "");
    if (!date) { if ((r[col.date] ?? "").trim()) skipped.push({ lineNo, reason: "date not recognised" }); continue; }
    let amount = 0;
    if (col.debit !== undefined || col.credit !== undefined) {
      const dr = col.debit !== undefined ? parseAmount(r[col.debit] ?? "") : null, cr = col.credit !== undefined ? parseAmount(r[col.credit] ?? "") : null;
      if (dr && cr) { skipped.push({ lineNo, reason: "both debit and credit filled" }); continue; }
      amount = cr ? cr.paise : dr ? -dr.paise : 0;
    } else {
      const a = parseAmount(r[col.amount] ?? "");
      const type = col.type !== undefined ? (r[col.type] ?? "").toLowerCase() : "";
      const sign = /^c/.test(type) ? 1 : /^d/.test(type) ? -1 : a?.sign ?? 0;
      if (a && sign === 0) { skipped.push({ lineNo, reason: "cannot tell money in from money out" }); continue; }
      amount = a ? a.paise * sign : 0;
    }
    if (!amount) { skipped.push({ lineNo, reason: "no amount" }); continue; }
    const bal = col.balance !== undefined ? parseAmount(r[col.balance] ?? "") : null;
    lines.push({
      lineNo, txnDate: date, amountPaise: amount,
      description: (r[col.description] ?? "").replace(/\s+/g, " ").slice(0, 500),
      reference: col.reference !== undefined && r[col.reference] ? r[col.reference].slice(0, 100) : null,
      balancePaise: bal ? bal.paise * (bal.sign === -1 ? -1 : 1) : null,
    });
    if (lines.length > MAX_LINES) throw new Error(`The file has more than ${MAX_LINES} transactions. Split it by month.`);
  }
  const columns = Object.fromEntries(Object.entries(col).map(([k, i]) => [k, rows[at][i]]));
  return { lines, skipped, columns };
}

// ───────────── matching ─────────────
export type OpenInvoice = { id: string; kind: "SALES" | "PURCHASE"; number: string; counterparty: string | null; invoiceDate: string; dueDate: string | null; openPaise: number };
export type Suggestion = { invoiceId: string; score: number; reason: string };

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const STOP = new Set(["PVT", "LTD", "PRIVATE", "LIMITED", "LLP", "AND", "THE", "CO", "COMPANY", "ENTERPRISES", "TRADERS", "INDIA", "M/S", "MS"]);
const words = (s: string) => s.toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));
const daysBetween = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86_400_000;

/**
 * Score each open invoice for one statement line. Money in looks for sales, money out for purchases.
 *  • amount equals the open balance (+0.5), or is smaller (part payment, +0.15);
 *  • the invoice number appears in the narration or reference (+0.35, only for numbers with ≥3 alphanumerics);
 *  • a distinctive word of the party's name appears (+0.15);
 *  • the date is on or after the invoice date and not more than 120 days after its due date (+0.05), before it (−0.3).
 * A suggestion needs a score of at least 0.6 and a lead of 0.15 over the next invoice; otherwise the line stays
 * unmatched for a person to pick.
 */
export function suggestMatch(line: Pick<StatementLine, "txnDate" | "description" | "reference" | "amountPaise">, open: readonly OpenInvoice[]): Suggestion | null {
  const kind = line.amountPaise > 0 ? "SALES" : "PURCHASE", amt = Math.abs(line.amountPaise);
  const text = norm(`${line.description} ${line.reference ?? ""}`), wordsIn = new Set(words(`${line.description} ${line.reference ?? ""}`));
  const scored = open.filter((o) => o.kind === kind && o.openPaise > 0 && amt <= o.openPaise).map((o) => {
    let score = 0; const why: string[] = [];
    if (amt === o.openPaise) { score += 0.5; why.push("amount equals the balance due"); } else { score += 0.15; why.push("part of the balance due"); }
    const num = norm(o.number);
    if (num.length >= 3 && text.includes(num)) { score += 0.35; why.push(`narration mentions ${o.number}`); }
    if (o.counterparty && words(o.counterparty).some((w) => wordsIn.has(w))) { score += 0.15; why.push("party name in narration"); }
    if (daysBetween(line.txnDate, o.invoiceDate) < 0) { score -= 0.3; why.push("dated before the invoice"); }
    else if (daysBetween(line.txnDate, o.dueDate ?? o.invoiceDate) <= 120) score += 0.05;
    return { invoiceId: o.id, score: Math.max(0, Math.min(1, Math.round(score * 1000) / 1000)), reason: why.join("; ") };
  }).sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.score < 0.6 || (next && best.score - next.score < 0.15)) return null;
  return best;
}
