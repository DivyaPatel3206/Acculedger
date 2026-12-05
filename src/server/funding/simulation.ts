/**
 * Supplier rating and funding/investment SIMULATION helpers. Pure.
 * Nothing here moves money, verifies identity, or constitutes an offer, a loan or a security.
 */
export const SIMULATION_NOTICE =
  "Simulation only. AccuLedger does not lend, raise capital, hold escrow, sell securities or move money. No returns are promised. Real funding, escrow, lending, equity/crowdfunding, KYC/KYB and disbursement require legal/regulatory review and licensed providers before activation.";

export type RatingInputs = {
  invoices: number; disputed: number; creditNotesPaise: bigint; purchasedPaise: bigint;
  paidOnTime: number; paidLate: number; gstinValid: boolean; openHighAlerts: number; monthsActive: number;
};
export type RatingFactor = { factor: string; weight: number; score: number; detail: string };
export type Rating = { stars: 1 | 2 | 3 | 4 | 5; points: number; factors: RatingFactor[]; method: "supplier-rating-v1"; sufficient: boolean; note: string };

/**
 * Transparent weighted score (0–100 → 1–5 stars). Inputs come from AccuLedger records only. With fewer than
 * 3 invoices the rating is marked insufficient (shown as 3 stars, "not enough data").
 */
export function rateSupplier(i: RatingInputs): Rating {
  const pct = (a: number, b: number) => (b > 0 ? a / b : 0);
  const disputeRate = pct(i.disputed, i.invoices);
  const creditRate = i.purchasedPaise > 0n ? Number((i.creditNotesPaise * 10000n) / i.purchasedPaise) / 10000 : 0;
  const onTime = i.paidOnTime + i.paidLate > 0 ? pct(i.paidOnTime, i.paidOnTime + i.paidLate) : null;
  const factors: RatingFactor[] = [
    { factor: "Dispute rate", weight: 30, score: Math.round(100 * Math.max(0, 1 - disputeRate * 4)), detail: `${i.disputed} of ${i.invoices} invoices disputed` },
    { factor: "Credit notes / returns", weight: 20, score: Math.round(100 * Math.max(0, 1 - creditRate * 5)), detail: `${(creditRate * 100).toFixed(1)}% of purchase value credited back` },
    { factor: "Our on-time settlement with them", weight: 10, score: onTime == null ? 50 : Math.round(100 * onTime), detail: onTime == null ? "no settled invoices yet" : `${i.paidOnTime} on time, ${i.paidLate} late` },
    { factor: "GSTIN format/checksum", weight: 15, score: i.gstinValid ? 100 : 0, detail: i.gstinValid ? "valid format (not a registry check)" : "missing or invalid" },
    { factor: "Open high/critical audit alerts", weight: 15, score: Math.max(0, 100 - i.openHighAlerts * 34), detail: `${i.openHighAlerts} open` },
    { factor: "Relationship length", weight: 10, score: Math.min(100, Math.round((i.monthsActive / 12) * 100)), detail: `${i.monthsActive} months of invoices` },
  ];
  const points = Math.round(factors.reduce((s, f) => s + f.score * f.weight, 0) / factors.reduce((s, f) => s + f.weight, 0));
  const sufficient = i.invoices >= 3;
  const stars = (sufficient ? Math.min(5, Math.max(1, Math.round(points / 20))) : 3) as Rating["stars"];
  return { stars, points, factors, method: "supplier-rating-v1", sufficient, note: sufficient ? "Computed from AccuLedger records; not a credit rating." : "Fewer than 3 invoices: not enough data (neutral 3 shown). Not a credit rating." };
}

/** MOCK KYC/KYB adapter. It performs format checks only and must never be presented as real verification. */
export type KybResult = { provider: "mock"; status: "MOCK_PASSED" | "MOCK_FAILED"; checks: { check: string; passed: boolean }[]; disclaimer: string };
export function mockKyb(input: { legalName: string | null; gstin: string | null; panLast4: string | null; gstinChecksumOk: (g: string) => boolean }): KybResult {
  const checks = [
    { check: "Legal name present", passed: !!input.legalName && input.legalName.trim().length >= 3 },
    { check: "GSTIN format and check character", passed: !!input.gstin && input.gstinChecksumOk(input.gstin) },
    { check: "PAN on file consistent with GSTIN (last 4 characters)", passed: !!input.gstin && !!input.panLast4 && input.gstin.slice(8, 12) === input.panLast4 },
  ];
  return { provider: "mock", status: checks.every((c) => c.passed) ? "MOCK_PASSED" : "MOCK_FAILED", checks, disclaimer: "MOCK — format checks on data the business entered. This is NOT KYC/KYB and verifies nothing about identity, ownership or legitimacy." };
}

export type ListingDraft = { title: string; description: string; targetPaise: bigint; minCommitmentPaise: bigint; riskDisclosure: string; closesOn: string | null };
/** Validation for a simulated listing. Disallows promised returns and requires an explicit risk disclosure. */
export function validateListing(d: ListingDraft, today: string): string[] {
  const p: string[] = [];
  if (d.title.trim().length < 5 || d.title.length > 120) p.push("Title must be 5–120 characters.");
  if (d.description.trim().length < 30 || d.description.length > 4000) p.push("Description must be 30–4000 characters.");
  if (d.targetPaise <= 0n || d.targetPaise > 100_000_000_00n) p.push("Target must be between ₹1 and ₹10 crore (simulated).");
  if (d.minCommitmentPaise <= 0n || d.minCommitmentPaise > d.targetPaise) p.push("Minimum commitment must be positive and not above the target.");
  if (d.riskDisclosure.trim().length < 80) p.push("Risk disclosure must be at least 80 characters.");
  if (d.closesOn && d.closesOn <= today) p.push("Closing date must be in the future.");
  if (PROMISE.test(`${d.title} ${d.description} ${d.riskDisclosure}`)) p.push("Remove promises of returns, guarantees or assured outcomes.");
  return p;
}
const PROMISE = /\b(guarantee[ds]?|assured|risk[- ]free|fixed returns?|sure[- ]shot|\d+\s?%\s*(?:returns?|p\.?a\.?|interest|yield))\b/i;

/** Simulated progress for display (never a real balance). */
export const progress = (committed: bigint, target: bigint) => (target > 0n ? Math.min(100, Number((committed * 1000n) / target) / 10) : 0);
