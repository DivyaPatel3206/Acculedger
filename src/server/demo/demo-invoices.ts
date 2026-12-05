/**
 * Fictional demo businesses and invoice text for scripts/seed-demo.ts. Pure (deterministic per seed) so the text can be
 * checked against the real parser and confirm-time validation in unit tests before it ever reaches a database.
 * Names, GSTINs (valid check digits, not real registrations) and amounts are invented.
 */
import { gstinCheckChar } from "@/lib/validation/india";

export const OWNER = "demo@acculedger.test", ACCOUNTANT = "demo-accounts@acculedger.test", BUYER = "demo-buyer@acculedger.test", AUDITOR = "demo-auditor@acculedger.test";
export const gst = (state: string, pan: string) => { const b = `${state}${pan}1Z`; return b + gstinCheckChar(b); };

// Fictional businesses (Gujarat 24, Maharashtra 27).
export const ME = { legalName: "Shree Ganesh Traders", pan: "ABCFS4321K", state: "24", city: "Surat", pincode: "395003", address: "14, Ring Road Textile Market" };
export const MEHTA = { legalName: "Mehta Retail Stores", pan: "AADFM5678L", state: "24", city: "Surat", pincode: "395007", address: "3, Ghod Dod Road" };
export const CUSTOMERS = [
  { name: MEHTA.legalName, gstin: gst(MEHTA.state, MEHTA.pan), habit: "ontime" as const },
  { name: "Anand Distributors", gstin: gst("24", "AAGFA2468P"), habit: "late" as const },
  { name: "Royal Home Needs", gstin: gst("27", "AAKFR1357Q"), habit: "ontime" as const },
  { name: "Bharat Fabrics Pvt Ltd", gstin: gst("27", "AABCB9753R"), habit: "late" as const },
  { name: "Om Sai Kirana", gstin: gst("24", "AAOPS8642S"), habit: "ontime" as const },
  { name: "Gujarat Packaging Co", gstin: gst("24", "AAGFG1122T"), habit: "mixed" as const },
];
export const SUPPLIERS = [
  { name: "Tapi Spinning Mills Pvt Ltd", gstin: gst("24", "AACCT3344U") },
  { name: "Narmada Polymers Ltd", gstin: gst("24", "AACCN5566V") },
  { name: "Deccan Steel Works", gstin: gst("27", "AACFD7788W") },
];
// Illustrative rates for the demo only (check current GST rates for real use).
export const ITEMS = [
  { d: "Cotton fabric", hsn: "5208", bp: 500, price: [180, 420] },
  { d: "Polyester yarn", hsn: "5402", bp: 500, price: [120, 260] },
  { d: "Steel hinges", hsn: "8302", bp: 1800, price: [40, 95] },
  { d: "LED bulb 9W", hsn: "8539", bp: 1800, price: [70, 140] },
  { d: "Packing tape", hsn: "3919", bp: 1800, price: [25, 60] },
] as const;

// ───────────── deterministic randomness and dates ─────────────
let seed = 20261203;
export const reseed = (s = 20261203) => { seed = s; };
export const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
export const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
export const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
export const DAY = 86_400_000;
export const today = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
export const dmy = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
export const money = (p: number) => {
  const [i, f] = (p / 100).toFixed(2).split("."), last3 = i.slice(-3), rest = i.slice(0, -3);
  return `${rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},` : ""}${last3}.${f}`;
};

// ───────────── invoice text, rendered image and stub OCR ─────────────
export type Line = { d: string; hsn: string; qty: number; pricePaise: number; taxablePaise: number; bp: number };
export type Inv = { no: string; issue: Date; due: Date; seller: { name: string; gstin: string }; buyer: { name: string; gstin: string }; lines: Line[]; taxable: number; cgst: number; sgst: number; igst: number; total: number };

export function makeInvoice(no: string, issue: Date, seller: Inv["seller"], buyer: Inv["buyer"], nLines: number, scale = 1): Inv {
  const lines: Line[] = Array.from({ length: nLines }, () => {
    const it = pick(ITEMS), qty = Math.max(1, Math.round(int(10, 120) * scale)), pricePaise = int(it.price[0], it.price[1]) * 100;
    return { d: it.d, hsn: it.hsn, qty, pricePaise, taxablePaise: qty * pricePaise, bp: it.bp };
  });
  const taxable = lines.reduce((a, l) => a + l.taxablePaise, 0);
  const inter = seller.gstin.slice(0, 2) !== buyer.gstin.slice(0, 2);
  // Per-line tax; intra-state split into equal CGST and SGST halves per line.
  let cgst = 0, sgst = 0, igst = 0;
  for (const l of lines) {
    const t = Math.round((l.taxablePaise * l.bp) / 10000);
    if (inter) igst += t; else { const h = Math.round(t / 2); cgst += h; sgst += h; }
  }
  return { no, issue, due: addDays(issue, 30), seller, buyer, lines, taxable, cgst, sgst, igst, total: taxable + cgst + sgst + igst };
}
export const invoiceText = (v: Inv) => [
  "TAX INVOICE", v.seller.name, `GSTIN: ${v.seller.gstin}`,
  `Invoice No: ${v.no}`, `Invoice Date: ${dmy(v.issue)}`, `Due Date: ${dmy(v.due)}`, "Payment Terms: Net 30",
  "Bill To:", v.buyer.name, `GSTIN: ${v.buyer.gstin}`,
  "Description  HSN  Qty  Rate  Taxable  GST%",
  ...v.lines.map((l) => `${l.d}  ${l.hsn}  ${l.qty}  ${money(l.pricePaise)}  ${money(l.taxablePaise)}  ${l.bp / 100}%`),
  `Taxable Value: ${money(v.taxable)}`,
  ...(v.igst ? [`IGST: ${money(v.igst)}`] : [`CGST: ${money(v.cgst)}`, `SGST: ${money(v.sgst)}`]),
  `Grand Total: ₹${money(v.total)}`,
].join("\n");

