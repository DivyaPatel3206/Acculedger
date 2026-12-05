/**
 * Discrepancy case rules shared by the UI and the service layer. The database function case_action() is the
 * authority; this mirror decides which actions to offer and is kept in step by tests on both sides.
 */
export const CATEGORIES = {
  TOTAL_MISMATCH: "Different total",
  QUANTITY_MISMATCH: "Different quantity",
  TAX_MISMATCH: "Different tax",
  INVOICE_NUMBER_MISMATCH: "Different invoice number",
  WRONG_BUYER: "Wrong buyer (not our purchase)",
  WRONG_SELLER: "Wrong seller",
  LINE_ITEM_MISMATCH: "Line items do not match",
  OTHER: "Other",
} as const;
export type Category = keyof typeof CATEGORIES;
export type CaseStatus = "OPEN" | "AWAITING_BUYER" | "RESOLVED" | "WITHDRAWN";
export type Side = "SELLER" | "BUYER";
export type CaseAction = "COMMENT" | "ADD_EVIDENCE" | "SELLER_REJECT" | "SELLER_CREDIT_NOTE" | "SELLER_CANCEL" | "BUYER_REOPEN" | "BUYER_WITHDRAW" | "BUYER_ACCEPT_RESOLUTION";

export const ACTION_LABELS: Record<CaseAction, string> = {
  COMMENT: "Comment",
  ADD_EVIDENCE: "Add evidence",
  SELLER_REJECT: "Keep original invoice",
  SELLER_CREDIT_NOTE: "Issue credit note",
  SELLER_CANCEL: "Cancel invoice",
  BUYER_REOPEN: "Reopen (still wrong)",
  BUYER_WITHDRAW: "Withdraw dispute",
  BUYER_ACCEPT_RESOLUTION: "Accept resolution",
};

export function availableActions(side: Side, status: CaseStatus): CaseAction[] {
  if (status === "RESOLVED" || status === "WITHDRAWN") return [];
  const common: CaseAction[] = ["COMMENT", "ADD_EVIDENCE"];
  if (side === "SELLER") return status === "OPEN" ? [...common, "SELLER_REJECT", "SELLER_CREDIT_NOTE", "SELLER_CANCEL"] : common;
  return status === "AWAITING_BUYER" ? [...common, "BUYER_ACCEPT_RESOLUTION", "BUYER_REOPEN", "BUYER_WITHDRAW"] : [...common, "BUYER_WITHDRAW"];
}
/** Who is expected to act next. */
export const responsibleFor = (status: CaseStatus): Side | null => (status === "OPEN" ? "SELLER" : status === "AWAITING_BUYER" ? "BUYER" : null);

export type SnapshotItem = { lineNo: number; description: string; quantity: string; unitPricePaise: number | string; taxRateBp: number; taxablePaise: number | string; taxPaise: number | string; totalPaise: number | string; hsn?: string | null; unit?: string | null };
export type Snapshot = {
  invoiceNumber: string; invoiceDate: string; dueDate: string | null;
  supplier: { name: string | null; gstin: string | null }; buyer: { name: string | null; gstin: string | null };
  subtotalPaise: number | string; cgstPaise: number | string; sgstPaise: number | string; igstPaise: number | string; taxPaise: number | string; totalPaise: number | string;
  items: SnapshotItem[]; supplyType?: string | null; taxRuleVersion?: string | null; placeOfSupplyState?: string | null; paymentTerms?: string | null;
};
export type BuyerClaim = {
  invoiceNumber?: string; totalPaise?: number; taxPaise?: number; buyerGstin?: string; sellerGstin?: string;
  items?: { lineNo: number; quantity?: string; unitPricePaise?: number; description?: string }[];
};
export type Difference = { field: string; seller: string; buyer: string };

const money = (p: number | string | bigint) => `₹${(Number(p) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Side-by-side differences between the seller's invoice and what the buyer says is right. Nothing is merged. */
export function differences(s: Snapshot, c: BuyerClaim): Difference[] {
  const d: Difference[] = [];
  if (c.invoiceNumber !== undefined && c.invoiceNumber !== s.invoiceNumber) d.push({ field: "Invoice number", seller: s.invoiceNumber, buyer: c.invoiceNumber });
  if (c.totalPaise !== undefined && BigInt(c.totalPaise) !== BigInt(s.totalPaise)) d.push({ field: "Total", seller: money(s.totalPaise), buyer: money(c.totalPaise) });
  if (c.taxPaise !== undefined && BigInt(c.taxPaise) !== BigInt(s.taxPaise)) d.push({ field: "Tax", seller: money(s.taxPaise), buyer: money(c.taxPaise) });
  if (c.buyerGstin !== undefined && c.buyerGstin !== (s.buyer.gstin ?? "")) d.push({ field: "Buyer GSTIN", seller: s.buyer.gstin ?? "—", buyer: c.buyerGstin || "—" });
  if (c.sellerGstin !== undefined && c.sellerGstin !== (s.supplier.gstin ?? "")) d.push({ field: "Seller GSTIN", seller: s.supplier.gstin ?? "—", buyer: c.sellerGstin || "—" });
  for (const ci of c.items ?? []) {
    const si = s.items.find((x) => x.lineNo === ci.lineNo);
    if (!si) { d.push({ field: `Line ${ci.lineNo}`, seller: "(not on invoice)", buyer: ci.description ?? "present" }); continue; }
    if (ci.quantity !== undefined && Number(ci.quantity) !== Number(si.quantity)) d.push({ field: `Line ${ci.lineNo} quantity`, seller: String(Number(si.quantity)), buyer: String(Number(ci.quantity)) });
    if (ci.unitPricePaise !== undefined && BigInt(ci.unitPricePaise) !== BigInt(si.unitPricePaise)) d.push({ field: `Line ${ci.lineNo} rate`, seller: money(si.unitPricePaise), buyer: money(ci.unitPricePaise) });
    if (ci.description !== undefined && ci.description.trim() !== si.description.trim()) d.push({ field: `Line ${ci.lineNo} description`, seller: si.description, buyer: ci.description });
  }
  return d;
}
