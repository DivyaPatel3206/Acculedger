/**
 * Auto-confirm rules for uploaded bills (Day 9). Pure: decides whether a freshly read bill may be confirmed without a
 * person reviewing it. Off by default; a business owner turns it on and sets the limits.
 *
 * A bill is confirmed automatically only when ALL of these hold:
 *  1. the business has switched auto-confirm on;
 *  2. the bill names this business's own GSTIN as seller (a sale) or buyer (a purchase);
 *  3. the other party is known: an earlier bill with the same counterparty GSTIN, of the same kind, was confirmed by a
 *     person (its relationship is reused, so the app never guesses the counterparty type);
 *  4. the reading found no errors AND no warnings (possible duplicate, missing due date, tax arithmetic, …);
 *  5. the reading confidence is at least the business's minimum;
 *  6. the total is at or below the business's limit;
 *  7. every line item was read (a bill with no lines is never auto-confirmed);
 *  8. the server read the bill itself. Text read on the uploader's device (browser OCR, free hosting) is treated like
 *     typed text, so a person always checks those bills.
 * Anything else stays in the review queue, with the reasons listed for the person who checks it.
 * A confirmed bill can still be flagged for a GST check afterwards (the tax engine runs at confirmation as usual).
 */
import type { Issue } from "@/server/extraction/types";
import type { Reviewed } from "@/server/extraction/reviewed";
import type { CounterpartyType, OrgType, Rel } from "@/server/services/relationship";

export type AutoConfirmSettings = { enabled: boolean; maxTotalPaise: bigint; minConfidence: number };
export type Prior = { relationship: Rel } | null;
export type Decision =
  | { confirm: true; kind: "SALES" | "PURCHASE"; counterpartyType: CounterpartyType; reasons: string[] }
  | { confirm: false; kind: "SALES" | "PURCHASE" | null; reasons: string[] };

/** Which side of the bill is this business? null when its GSTIN is not on the bill. */
export function kindFor(ownGstin: string | null | undefined, r: Pick<Reviewed, "sellerGstin" | "buyerGstin">): "SALES" | "PURCHASE" | null {
  if (!ownGstin) return null;
  if (r.sellerGstin === ownGstin && r.buyerGstin !== ownGstin) return "SALES";
  if (r.buyerGstin === ownGstin && r.sellerGstin !== ownGstin) return "PURCHASE";
  return null;
}

/** Counterparty type implied by a relationship, from this business's side. */
export function counterpartyFrom(rel: Rel, kind: "SALES" | "PURCHASE", me: OrgType): CounterpartyType | null {
  const [seller, buyer] = rel.split("_TO_") as [string, string];
  const mine = kind === "SALES" ? seller : buyer, other = kind === "SALES" ? buyer : seller;
  if (mine !== me) return null; // relationship recorded from a different business type: do not reuse
  return other as CounterpartyType;
}

export function decide(input: {
  settings: AutoConfirmSettings;
  ownGstin: string | null | undefined;
  orgType: OrgType;
  reviewed: Reviewed;
  issues: readonly Issue[];
  confidence: number | null;
  prior: Prior;
  /** The text came from the uploader's own device (src/lib/ocr/device-pages.ts). */
  readOnDevice?: boolean;
}): Decision {
  const { settings: s, reviewed: r } = input;
  const kind = kindFor(input.ownGstin, r);
  const reasons: string[] = [];
  if (!s.enabled) return { confirm: false, kind, reasons: ["Auto-confirm is off for this business."] };
  if (!kind) reasons.push("Your GSTIN was not found as the seller or the buyer on this bill.");
  if (kind && !input.prior) reasons.push(`First bill from this ${kind === "SALES" ? "customer" : "supplier"}: a person confirms the first one.`);
  const cp = kind && input.prior ? counterpartyFrom(input.prior.relationship, kind, input.orgType) : null;
  if (kind && input.prior && !cp) reasons.push("The earlier bill with this party was recorded differently; please confirm this one by hand.");
  const errs = input.issues.filter((i) => i.severity === "error"), warns = input.issues.filter((i) => i.severity !== "error");
  if (errs.length) reasons.push(`Problems to fix: ${errs.map((i) => i.message).slice(0, 3).join(" ")}`);
  if (warns.length) reasons.push(`Things to check: ${warns.map((i) => i.message).slice(0, 3).join(" ")}`);
  if (input.confidence == null || input.confidence < s.minConfidence)
    reasons.push(`Reading confidence ${input.confidence == null ? "unknown" : `${Math.round(input.confidence * 100)}%`} is below the ${Math.round(s.minConfidence * 100)}% minimum.`);
  if (r.totalPaise == null) reasons.push("The total could not be read.");
  else if (BigInt(r.totalPaise) > s.maxTotalPaise) reasons.push("The total is above your auto-confirm limit.");
  if (!r.items.length) reasons.push("No line items were read.");
  if (input.readOnDevice) reasons.push("This bill was read on the uploader's device: a person checks it before it is recorded.");
  if (reasons.length || !kind || !cp) return { confirm: false, kind, reasons };
  return { confirm: true, kind, counterpartyType: cp, reasons: ["Known party, no problems or warnings, confidence and amount within your limits."] };
}
