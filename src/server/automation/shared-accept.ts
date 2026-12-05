/**
 * Auto-accept for invoices a supplier shares through AccuLedger (Day 9). Pure. Accepting means "this matches what
 * we bought": it posts the purchase on the buyer's books. So it happens only for a supplier with a clean record:
 *  1. the buyer switched the rule on;
 *  2. at least `minHistory` earlier invoices from this supplier were accepted by a person (or this rule);
 *  3. no invoice from this supplier was disputed in the last 180 days, and none is disputed now;
 *  4. the invoice total is at or below the buyer's limit;
 *  5. if the buyer already recorded this purchase themselves, it must match (checked again at acceptance).
 * Anything else waits in Purchases for a person, who can accept or dispute it as usual.
 */
export type SharedAcceptRule = { enabled: boolean; maxTotalPaise: bigint; minHistory: number };
export type SupplierHistory = { accepted: number; disputedRecently: number; disputedOpen: number };

export function decideSharedAccept(rule: SharedAcceptRule, h: SupplierHistory, totalPaise: bigint): { accept: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!rule.enabled) return { accept: false, reasons: ["Auto-accept is off."] };
  if (h.accepted < rule.minHistory) reasons.push(`Only ${h.accepted} earlier invoice${h.accepted === 1 ? "" : "s"} from this supplier were accepted (the rule needs ${rule.minHistory}).`);
  if (h.disputedOpen > 0) reasons.push("An invoice from this supplier is disputed right now.");
  else if (h.disputedRecently > 0) reasons.push("An invoice from this supplier was disputed in the last 180 days.");
  if (totalPaise > rule.maxTotalPaise) reasons.push("The total is above your auto-accept limit.");
  return reasons.length ? { accept: false, reasons } : { accept: true, reasons: ["Trusted supplier with a clean record, within your limit."] };
}
