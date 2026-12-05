/**
 * Configured GST rule sets. These are CONFIGURATION, not legal advice: every value here must be checked against the
 * current CGST/SGST/IGST Acts, rate notifications and a qualified reviewer before production use.
 *
 * A rule set is chosen by the invoice (supply) date. The engine records `version` on every calculation so a later
 * change to this file never silently re-interprets old invoices.
 */
export type RuleSet = {
  version: string;
  effectiveFrom: string; // inclusive, YYYY-MM-DD
  effectiveTo: string | null; // inclusive
  /** Rates (basis points) treated as ordinary slabs. 1800 = 18%. */
  standardRatesBp: readonly number[];
  /** Notified special rates for specific goods; valid, but flagged so a human confirms the classification. */
  specialRatesBp: readonly number[];
  /** Rates that may still apply to a few items under transition (e.g. pending compensation-cess notification). Flagged. */
  transitionalRatesBp: readonly number[];
  notes: string;
};

export const GST_RULE_SETS: readonly RuleSet[] = [
  {
    version: "IN-GST-2017-07-01",
    effectiveFrom: "2017-07-01",
    effectiveTo: "2025-09-21",
    standardRatesBp: [0, 500, 1200, 1800, 2800],
    specialRatesBp: [10, 25, 150, 300],
    transitionalRatesBp: [],
    notes: "Pre-GST 2.0 slabs 0/5/12/18/28%. Compensation cess is not modelled.",
  },
  {
    version: "IN-GST-2025-09-22",
    effectiveFrom: "2025-09-22",
    effectiveTo: null,
    standardRatesBp: [0, 500, 1800, 4000],
    specialRatesBp: [10, 25, 150, 300],
    transitionalRatesBp: [1200, 2800],
    notes:
      "GST 2.0 slabs 0/5/18/40% (56th GST Council, effective 22 Sep 2025). 12%/28% retained only for items still awaiting notification (e.g. some tobacco products); always flagged. Compensation cess is not modelled.",
  },
];

/** State/UT codes where the local levy is UTGST rather than SGST (UTs without legislature). Verify before production. */
export const UTGST_STATE_CODES: readonly string[] = ["04", "26", "31", "35", "38"];
/** "Other Territory" and codes the engine will not classify automatically. */
export const REVIEW_STATE_CODES: readonly string[] = ["97", "99"];
/** Pseudo place-of-supply for supplies outside India (export). */
export const OUTSIDE_INDIA = "96";

export function ruleSetFor(date: string, sets: readonly RuleSet[] = GST_RULE_SETS): RuleSet | null {
  return sets.find((s) => date >= s.effectiveFrom && (s.effectiveTo === null || date <= s.effectiveTo)) ?? null;
}
