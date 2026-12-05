import type { Issue } from "@/server/extraction/types";

export type OrgType = "INDUSTRY" | "SUPPLIER" | "RETAILER";
export type CounterpartyType = OrgType | "CUSTOMER";
export type Rel = "INDUSTRY_TO_SUPPLIER" | "SUPPLIER_TO_RETAILER" | "RETAILER_TO_CUSTOMER" | "RETAILER_TO_RETAILER";
export class RelationshipError extends Error {}

const PAIRS: Record<string, Rel> = {
  "INDUSTRY>SUPPLIER": "INDUSTRY_TO_SUPPLIER",
  "SUPPLIER>RETAILER": "SUPPLIER_TO_RETAILER",
  "RETAILER>CUSTOMER": "RETAILER_TO_CUSTOMER",
  "RETAILER>RETAILER": "RETAILER_TO_RETAILER",
};
/** One model, four relationships. SALES: my org sells. PURCHASE: my org buys. Anything else is rejected, not coerced. */
export function relationshipFor(me: OrgType, kind: "SALES" | "PURCHASE", counterparty: CounterpartyType): Rel {
  const [seller, buyer] = kind === "SALES" ? [me, counterparty] : [counterparty, me];
  const rel = PAIRS[`${seller}>${buyer}`];
  if (!rel) throw new RelationshipError(`A ${seller.toLowerCase()} → ${buyer.toLowerCase()} transaction is not a supported relationship.`);
  return rel;
}

/** The document must name MY business on my side. Compared only against my own GSTIN. */
export function identityIssues(kind: "SALES" | "PURCHASE", own: string | null | undefined, r: { sellerGstin: string | null; buyerGstin: string | null }): Issue[] {
  const mine = kind === "SALES" ? r.sellerGstin : r.buyerGstin, side = kind === "SALES" ? "seller" : "buyer";
  if (!own) return [{ severity: "warning", code: "OWN_GSTIN_UNKNOWN", field: `${side}Gstin`, message: "Your business profile has no GSTIN, so the invoice could not be matched to your business." }];
  if (!mine) return [{ severity: "warning", code: "OWN_GSTIN_ABSENT", field: `${side}Gstin`, message: `The ${side} GSTIN is not on the document, so it could not be matched to your business.` }];
  if (mine !== own) return [{ severity: "error", code: "NOT_MY_BUSINESS", field: `${side}Gstin`, message: `The ${side} GSTIN on this document is not your business's GSTIN. You cannot confirm it as your ${kind === "SALES" ? "sale" : "purchase"}.` }];
  return [];
}
