import { z } from "zod";
import { gstinChecksumOk, GSTIN_RE } from "@/lib/validation/india";
import { isValidIsoDate } from "./parse-utils";
import type { InvoiceFields, Issue } from "./types";

const paise = z.number().int().min(0).max(1e13).nullable();
const str = (n: number) => z.string().trim().max(n).nullable();
export const reviewedItemSchema = z.object({
  description: str(300), hsn: str(8), quantity: z.string().trim().regex(/^\d{1,11}(\.\d{1,3})?$/).nullable(),
  unit: str(10), unitPricePaise: paise, discountPaise: paise, taxablePaise: paise, taxRateBp: z.number().int().min(0).max(10000).nullable(),
});
/** The human-confirmed structure. Plain values (no confidence); the OCR candidates stay untouched in ocr_results.fields. */
export const reviewedSchema = z.object({
  sellerName: str(150), sellerGstin: str(15), buyerName: str(150), buyerGstin: str(15),
  invoiceNumber: str(60), invoiceDate: str(10), dueDate: str(10), poReference: str(60), paymentTerms: str(120),
  items: z.array(reviewedItemSchema).max(200),
  taxableValuePaise: paise, cgstPaise: paise, sgstPaise: paise, igstPaise: paise, otherChargesPaise: paise, totalPaise: paise,
});
export type Reviewed = z.infer<typeof reviewedSchema>;
export type ReviewedItem = z.infer<typeof reviewedItemSchema>;

export function toReviewed(f: InvoiceFields): Reviewed {
  const v = <T,>(x: { value: T | null }) => x.value;
  return {
    sellerName: v(f.sellerName), sellerGstin: v(f.sellerGstin), buyerName: v(f.buyerName), buyerGstin: v(f.buyerGstin),
    invoiceNumber: v(f.invoiceNumber), invoiceDate: v(f.invoiceDate), dueDate: v(f.dueDate),
    poReference: v(f.poReference), paymentTerms: v(f.paymentTerms),
    items: f.items.map((i) => ({
      description: v(i.description), hsn: v(i.hsn), quantity: v(i.quantity), unit: v(i.unit),
      unitPricePaise: v(i.unitPricePaise), discountPaise: v(i.discountPaise), taxablePaise: v(i.taxablePaise), taxRateBp: v(i.taxRateBp),
    })),
    taxableValuePaise: v(f.taxableValuePaise), cgstPaise: v(f.cgstPaise), sgstPaise: v(f.sgstPaise),
    igstPaise: v(f.igstPaise), otherChargesPaise: v(f.otherChargesPaise), totalPaise: v(f.totalPaise),
  };
}

/** Flat key -> value map used for field-level review history ("items.0.hsn", "totalPaise", ...). */
export function flatten(r: Reviewed): Record<string, string | null> {
  const o: Record<string, string | null> = {};
  for (const [k, val] of Object.entries(r)) {
    if (k === "items") continue;
    o[k] = val === null || val === undefined ? null : String(val);
  }
  r.items.forEach((it, i) => Object.entries(it).forEach(([k, val]) => (o[`items.${i}.${k}`] = val === null ? null : String(val))));
  return o;
}

const TOL = 100; // 1 rupee: tolerance for line-level rounding only
const SLABS_BP = [0, 25, 300, 500, 1200, 1800, 2800];
const z0 = (n: number | null) => n ?? 0;

/** Deterministic checks. Pure: same input, same issues. Errors block confirmation; warnings need human acknowledgement. */
export function validateInvoice(r: Reviewed, today = new Date()): Issue[] {
  const out: Issue[] = [];
  const add = (severity: Issue["severity"], code: string, field: string, message: string) => out.push({ severity, code, field, message });
  const req = (field: keyof Reviewed, label: string) => {
    const x = r[field];
    if (x === null || x === undefined || x === "") add("error", "MISSING_REQUIRED", field, `${label} is missing. Enter it from the original document; it was not guessed.`);
  };
  req("sellerName", "Seller name"); req("buyerName", "Buyer name"); req("invoiceNumber", "Invoice number");
  req("invoiceDate", "Invoice date"); req("totalPaise", "Total amount");
  if (r.items.length === 0) add("error", "NO_ITEMS", "items", "No line items were found. Add at least one.");

  for (const [f, label] of [["sellerGstin", "Seller"], ["buyerGstin", "Buyer"]] as const) {
    const g = r[f];
    if (!g) {
      if (f === "sellerGstin") add("warning", "NO_SELLER_GSTIN", f, "Seller GSTIN not found. Fine only for an unregistered seller.");
      continue;
    }
    if (!GSTIN_RE.test(g)) add("error", "GSTIN_FORMAT", f, `${label} GSTIN is not in a valid format.`);
    else if (!gstinChecksumOk(g)) add("warning", "GSTIN_CHECKSUM", f, `${label} GSTIN fails its check character: possibly an OCR misread. Format/checksum is not proof the GSTIN exists.`);
  }
  if (r.sellerGstin && r.sellerGstin === r.buyerGstin) add("error", "SAME_PARTY", "buyerGstin", "Seller and buyer GSTIN are identical.");
  else if (r.sellerName && r.buyerName && r.sellerName.toLowerCase() === r.buyerName.toLowerCase()) add("warning", "SAME_PARTY_NAME", "buyerName", "Seller and buyer names are identical.");

  if (r.invoiceDate && !isValidIsoDate(r.invoiceDate)) add("error", "DATE_INVALID", "invoiceDate", "Invoice date is not a valid date.");
  if (r.dueDate && !isValidIsoDate(r.dueDate)) add("error", "DATE_INVALID", "dueDate", "Due date is not a valid date.");
  if (r.invoiceDate && r.dueDate && isValidIsoDate(r.invoiceDate) && isValidIsoDate(r.dueDate) && r.dueDate < r.invoiceDate)
    add("error", "DUE_BEFORE_INVOICE", "dueDate", "Due date is earlier than the invoice date.");
  if (r.invoiceDate && isValidIsoDate(r.invoiceDate) && r.invoiceDate > new Date(today.getTime() + 86_400_000).toISOString().slice(0, 10))
    add("error", "DATE_FUTURE", "invoiceDate", "Invoice date is in the future.");

  let lineSum = 0, lineComplete = true;
  r.items.forEach((it, i) => {
    const p = `items.${i}`;
    if (!it.description) add("error", "MISSING_REQUIRED", `${p}.description`, `Line ${i + 1}: description is missing.`);
    if (it.quantity === null || +it.quantity <= 0) add("error", "ITEM_QTY", `${p}.quantity`, `Line ${i + 1}: quantity is missing or not positive.`);
    if (it.taxablePaise === null) { lineComplete = false; add("error", "MISSING_REQUIRED", `${p}.taxablePaise`, `Line ${i + 1}: taxable amount is missing.`); }
    else lineSum += it.taxablePaise;
    if (it.hsn === null || it.hsn === "") add("warning", "HSN_UNRESOLVED", `${p}.hsn`, `Line ${i + 1}: HSN/SAC not found. It is not auto-assigned; confirm the correct code and GST rate yourself.`);
    else if (!/^\d{4}(\d{2}(\d{2})?)?$/.test(it.hsn)) add("error", "HSN_FORMAT", `${p}.hsn`, `Line ${i + 1}: HSN/SAC must be 4, 6 or 8 digits.`);
    if (it.quantity !== null && it.unitPricePaise !== null && it.taxablePaise !== null) {
      const [ip, fp = ""] = it.quantity.split(".");
      const qMilli = Number(ip) * 1000 + Number(fp.padEnd(3, "0"));
      const expected = Math.round((qMilli * it.unitPricePaise) / 1000) - z0(it.discountPaise);
      if (Math.abs(expected - it.taxablePaise) > TOL)
        add("error", "LINE_MISMATCH", `${p}.taxablePaise`, `Line ${i + 1}: quantity × rate − discount = ${(expected / 100).toFixed(2)}, but taxable amount is ${(it.taxablePaise / 100).toFixed(2)}.`);
    }
  });

  const tax = z0(r.cgstPaise) + z0(r.sgstPaise) + z0(r.igstPaise);
  if (r.taxableValuePaise === null) add("error", "MISSING_REQUIRED", "taxableValuePaise", "Taxable value is missing.");
  else if (r.items.length && lineComplete && Math.abs(lineSum - r.taxableValuePaise) > TOL)
    add("error", "SUBTOTAL_MISMATCH", "taxableValuePaise", `Line items add up to ${(lineSum / 100).toFixed(2)} but taxable value is ${(r.taxableValuePaise / 100).toFixed(2)}.`);
  if (r.taxableValuePaise !== null && r.totalPaise !== null) {
    const expected = r.taxableValuePaise + z0(r.otherChargesPaise) + tax;
    if (expected !== r.totalPaise)
      add("error", "TOTAL_MISMATCH", "totalPaise", `Taxable + other charges + taxes = ${(expected / 100).toFixed(2)}, but total is ${(r.totalPaise / 100).toFixed(2)}. Record any round-off under other charges.`);
  }
  if (z0(r.igstPaise) > 0 && (z0(r.cgstPaise) > 0 || z0(r.sgstPaise) > 0)) add("error", "TAX_TYPE_CONFLICT", "igstPaise", "IGST cannot be charged together with CGST/SGST.");
  if (z0(r.cgstPaise) !== z0(r.sgstPaise)) add("warning", "CGST_SGST_UNEQUAL", "sgstPaise", "CGST and SGST differ; they are normally equal.");
  const ss = r.sellerGstin?.slice(0, 2), bs = r.buyerGstin?.slice(0, 2);
  if (ss && bs && GSTIN_RE.test(r.sellerGstin!) && GSTIN_RE.test(r.buyerGstin!)) {
    if (ss === bs && z0(r.igstPaise) > 0) add("warning", "TAX_TYPE_VS_STATE", "igstPaise", "Seller and buyer are in the same state but IGST is charged. Check the place of supply.");
    if (ss !== bs && (z0(r.cgstPaise) > 0 || z0(r.sgstPaise) > 0)) add("warning", "TAX_TYPE_VS_STATE", "cgstPaise", "Seller and buyer are in different states but CGST/SGST is charged. Check the place of supply.");
  }
  if (r.taxableValuePaise && tax > 0) {
    const bp = Math.round((tax * 10000) / r.taxableValuePaise);
    if (!SLABS_BP.some((s) => Math.abs(s - bp) <= 15))
      add("warning", "UNUSUAL_RATE", "taxableValuePaise", `Effective tax rate is ${(bp / 100).toFixed(2)}%, which is not a standard GST slab (mixed-rate invoices are possible). Not asserting correctness.`);
  } else if (r.taxableValuePaise && tax === 0) add("warning", "NO_TAX", "cgstPaise", "No GST amounts found. Confirm the supply is exempt/nil-rated or unregistered.");
  return out;
}
export const hasBlocking = (issues: Issue[]) => issues.some((i) => i.severity === "error");
