import { gstinCheckChar } from "@/lib/validation/india";

export const g = (state: string, pan: string) => { const b = `${state}${pan}1Z`; return b + gstinCheckChar(b); };
export const S = g("27", "AAAPL1234C"), B = g("24", "AAACB2230M");
export const invText = (o: Partial<Record<string, string>> = {}) => [
  o.seller ?? "ACME TRADERS PVT LTD", `GSTIN: ${o.sg ?? S}`, "TAX INVOICE",
  `Invoice No: ${o.no ?? "INV-001"}   Invoice Date: ${o.date ?? "12/05/2025"}`, ...(o.due ? [`Due Date: ${o.due}`] : []),
  ...(o.po ? [`PO Number: ${o.po}`] : []), "Payment Terms: Net 30",
  `Bill To: ${o.buyer ?? "Beta Retail LLP"}`, `GSTIN: ${o.bg ?? B}`,
  "Description   HSN   Qty  Rate   Amount", "Steel Rod 10mm  7214  10 Nos  500.00  5000.00",
  `Taxable Value ${o.taxable ?? "5000.00"}`, `CGST 9% ${o.cgst ?? "450.00"}`, `SGST 9% ${o.sgst ?? "450.00"}`, `Grand Total ${o.total ?? "5900.00"}`,
].join("\n");
