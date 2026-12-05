/**
 * Rules-based GST calculation. Pure functions, integer paise (bigint), no I/O.
 *
 * Rounding (documented and tested):
 *  - Tax is computed PER LINE and PER HEAD, half-up to the nearest paisa:
 *      IGST = round_half_up(taxable × rateBp / 10 000)
 *      CGST = SGST/UTGST = round_half_up(taxable × rateBp / 20 000)   (each half computed separately)
 *  - Invoice totals are the sum of line components. No invoice-level re-rounding and no rupee round-off line.
 *  - So an intra-state line's CGST + SGST can differ by 1 paisa from the same line's IGST. That is expected.
 *
 * Supply type comes from the transaction context: supplier state vs place of supply. Nothing is assumed.
 * Anything the engine cannot classify with confidence sets `reviewRequired` with a reason. It never claims compliance.
 */
import { GST_RULE_SETS, OUTSIDE_INDIA, REVIEW_STATE_CODES, UTGST_STATE_CODES, ruleSetFor, type RuleSet } from "./gst-rules";

export type SupplyType = "INTRA_STATE" | "INTER_STATE" | "UNKNOWN";
export type ReviewReason = { code: string; message: string; line?: number };
export type TaxContext = {
  supplyDate: string; // YYYY-MM-DD (invoice date)
  supplierStateCode: string | null;
  placeOfSupplyStateCode: string | null;
  reverseCharge?: boolean;
  supplierIsComposition?: boolean;
  recipientIsSez?: boolean;
};
export type TaxLineInput = { taxablePaise: bigint | number; rateBp: number | null; hsn?: string | null };
export type TaxLine = { lineNo: number; taxablePaise: bigint; rateBp: number | null; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint; taxPaise: bigint; totalPaise: bigint };
export type TaxHeads = { cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint };
export type GstCalculation = {
  ruleVersion: string | null;
  supplyType: SupplyType;
  localLevy: "SGST" | "UTGST";
  lines: TaxLine[];
  totals: TaxHeads & { taxablePaise: bigint; taxPaise: bigint; totalPaise: bigint };
  reviewRequired: boolean;
  reviewReasons: ReviewReason[];
};

const b = (v: bigint | number) => (typeof v === "bigint" ? v : BigInt(Math.round(v)));
/** Half-up division for non-negative numerators. */
export function divHalfUp(n: bigint, d: bigint): bigint {
  if (n < 0n || d <= 0n) throw new RangeError("divHalfUp expects n >= 0 and d > 0");
  return (n * 2n + d) / (d * 2n);
}
export function supplyTypeFor(ctx: Pick<TaxContext, "supplierStateCode" | "placeOfSupplyStateCode" | "recipientIsSez">): SupplyType {
  const s = ctx.supplierStateCode, p = ctx.placeOfSupplyStateCode;
  if (!s || !p) return "UNKNOWN";
  if (ctx.recipientIsSez || p === OUTSIDE_INDIA) return "INTER_STATE"; // zero-rated supplies are inter-state (IGST Act s.16)
  return s === p ? "INTRA_STATE" : "INTER_STATE";
}

export function calculateGst(ctx: TaxContext, input: readonly TaxLineInput[], sets: readonly RuleSet[] = GST_RULE_SETS): GstCalculation {
  const reasons: ReviewReason[] = [];
  const rules = ruleSetFor(ctx.supplyDate, sets);
  if (!rules) reasons.push({ code: "NO_RULE_SET", message: `No GST rule set is configured for ${ctx.supplyDate}.` });
  const supplyType = supplyTypeFor(ctx);
  if (supplyType === "UNKNOWN")
    reasons.push({ code: "PLACE_OF_SUPPLY_UNKNOWN", message: "Supplier state or place of supply is missing, so intra/inter-state treatment cannot be decided." });
  for (const code of [ctx.supplierStateCode, ctx.placeOfSupplyStateCode])
    if (code && REVIEW_STATE_CODES.includes(code)) reasons.push({ code: "SPECIAL_TERRITORY", message: `State code ${code} needs manual classification.` });
  if (ctx.placeOfSupplyStateCode === OUTSIDE_INDIA || ctx.recipientIsSez)
    reasons.push({ code: "ZERO_RATED", message: "Export/SEZ supply: zero-rating (LUT/bond or refund route) is not modelled." });
  if (ctx.reverseCharge) reasons.push({ code: "REVERSE_CHARGE", message: "Reverse charge: tax is payable by the recipient; treatment must be reviewed." });
  if (ctx.supplierIsComposition) reasons.push({ code: "COMPOSITION", message: "Composition supplier: no tax is collected on the invoice and no ITC is available." });

  const localLevy = (ctx.placeOfSupplyStateCode && UTGST_STATE_CODES.includes(ctx.placeOfSupplyStateCode)) ? "UTGST" : "SGST";
  if (supplyType === "INTRA_STATE" && localLevy === "UTGST")
    reasons.push({ code: "UTGST", message: "Union territory without legislature: the local levy is UTGST (shown in the SGST column)." });

  const lines = input.map((l, i): TaxLine => {
    const taxable = b(l.taxablePaise);
    if (taxable < 0n) throw new RangeError("taxable value cannot be negative; use a credit note");
    const rate = l.rateBp;
    let cgst = 0n, sgst = 0n, igst = 0n;
    if (rate === null) reasons.push({ code: "RATE_MISSING", message: "No GST rate for this line.", line: i + 1 });
    else if (!Number.isInteger(rate) || rate < 0 || rate > 10_000) reasons.push({ code: "RATE_INVALID", message: `Rate ${rate} bp is not valid.`, line: i + 1 });
    else {
      if (rules && !rules.standardRatesBp.includes(rate)) {
        if (rules.specialRatesBp.includes(rate)) reasons.push({ code: "SPECIAL_RATE", message: `${rate / 100}% is a special rate; confirm the HSN classification.`, line: i + 1 });
        else if (rules.transitionalRatesBp.includes(rate)) reasons.push({ code: "TRANSITIONAL_RATE", message: `${rate / 100}% is not a current slab under ${rules.version}; confirm it still applies to this item.`, line: i + 1 });
        else reasons.push({ code: "RATE_NOT_CONFIGURED", message: `${rate / 100}% is not a configured rate under ${rules.version}.`, line: i + 1 });
      }
      if (!l.hsn) reasons.push({ code: "HSN_MISSING", message: "No HSN/SAC code; the rate cannot be checked against a classification.", line: i + 1 });
      if (supplyType === "INTRA_STATE") { cgst = divHalfUp(taxable * BigInt(rate), 20_000n); sgst = cgst; }
      else if (supplyType === "INTER_STATE") igst = divHalfUp(taxable * BigInt(rate), 10_000n);
    }
    if (ctx.reverseCharge || ctx.supplierIsComposition) { cgst = 0n; sgst = 0n; igst = 0n; }
    const tax = cgst + sgst + igst;
    return { lineNo: i + 1, taxablePaise: taxable, rateBp: rate, cgstPaise: cgst, sgstPaise: sgst, igstPaise: igst, taxPaise: tax, totalPaise: taxable + tax };
  });
  const sum = (k: keyof TaxLine) => lines.reduce((a, l) => a + (l[k] as bigint), 0n);
  const totals = { taxablePaise: sum("taxablePaise"), cgstPaise: sum("cgstPaise"), sgstPaise: sum("sgstPaise"), igstPaise: sum("igstPaise"), taxPaise: sum("taxPaise"), totalPaise: sum("totalPaise") };
  return { ruleVersion: rules?.version ?? null, supplyType, localLevy, lines, totals, reviewRequired: reasons.length > 0, reviewReasons: dedupe(reasons) };
}

function dedupe(r: ReviewReason[]) {
  const seen = new Set<string>();
  return r.filter((x) => { const k = `${x.code}:${x.line ?? ""}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * Compares the tax printed on an invoice with the engine's recomputation. A difference within one paisa per line
 * per head is reported as rounding (informational); larger differences or a wrong head require review.
 */
export function compareWithPrinted(calc: GstCalculation, printed: TaxHeads): ReviewReason[] {
  const out: ReviewReason[] = [];
  const t = calc.totals, n = BigInt(Math.max(1, calc.lines.length));
  if (calc.supplyType === "INTRA_STATE" && printed.igstPaise > 0n) out.push({ code: "WRONG_TAX_HEAD", message: "Intra-state supply but the invoice charges IGST." });
  if (calc.supplyType === "INTER_STATE" && (printed.cgstPaise > 0n || printed.sgstPaise > 0n)) out.push({ code: "WRONG_TAX_HEAD", message: "Inter-state supply but the invoice charges CGST/SGST." });
  for (const [k, label] of [["cgstPaise", "CGST"], ["sgstPaise", "SGST/UTGST"], ["igstPaise", "IGST"]] as const) {
    const d = printed[k] - t[k], abs = d < 0n ? -d : d;
    if (abs === 0n) continue;
    out.push(abs <= n
      ? { code: "ROUNDING_DIFFERENCE", message: `${label} differs from the per-line recomputation by ${abs} paise (rounding).` }
      : { code: "TAX_AMOUNT_MISMATCH", message: `${label} on the invoice differs from the recomputed amount by ₹${(Number(abs) / 100).toFixed(2)}.` });
  }
  return out;
}
export const needsReview = (r: ReviewReason[]) => r.some((x) => x.code !== "ROUNDING_DIFFERENCE");

// ───────────── Period summary and indicative set-off ─────────────

export type GstPosition = { output: TaxHeads; input: TaxHeads };
export type SetOff = {
  /** utilised[credit head][liability head] */
  utilised: { igst: TaxHeads; cgst: TaxHeads; sgst: TaxHeads };
  cashPayable: TaxHeads;
  creditCarriedForward: TaxHeads;
  netPayablePaise: bigint;
};
const min = (a: bigint, c: bigint) => (a < c ? a : c);
const pos = (a: bigint) => (a > 0n ? a : 0n);
const z = (): TaxHeads => ({ cgstPaise: 0n, sgstPaise: 0n, igstPaise: 0n });

/**
 * Indicative ITC utilisation in the order configured from CGST Act s.49/49A/49B and CGST Rule 88A:
 *  1. IGST credit -> IGST liability, then the remainder -> CGST and SGST (any order/proportion; we fill the part
 *     that CGST/SGST credit cannot cover first, which minimises cash). IGST credit is exhausted before (2).
 *  2. CGST credit -> CGST, then IGST.  3. SGST credit -> SGST, then IGST.  CGST never pays SGST and vice versa.
 * Uses POTENTIAL input tax credit as recorded; eligibility (s.16/17, GSTR-2B matching, blocked credits, time limits)
 * is NOT validated. Not a return and not filing advice.
 */
export function indicativeSetOff(p: GstPosition): SetOff {
  const L = { ...p.output }, C = { ...p.input };
  const u = { igst: z(), cgst: z(), sgst: z() };
  // 1. IGST credit
  let x = min(C.igstPaise, L.igstPaise); u.igst.igstPaise = x; C.igstPaise -= x; L.igstPaise -= x;
  const gapC = pos(L.cgstPaise - C.cgstPaise), gapS = pos(L.sgstPaise - C.sgstPaise);
  x = min(C.igstPaise, gapC); u.igst.cgstPaise += x; C.igstPaise -= x; L.cgstPaise -= x;
  x = min(C.igstPaise, gapS); u.igst.sgstPaise += x; C.igstPaise -= x; L.sgstPaise -= x;
  x = min(C.igstPaise, L.cgstPaise); u.igst.cgstPaise += x; C.igstPaise -= x; L.cgstPaise -= x; // IGST credit must be exhausted first
  x = min(C.igstPaise, L.sgstPaise); u.igst.sgstPaise += x; C.igstPaise -= x; L.sgstPaise -= x;
  // 2./3. CGST and SGST credit
  x = min(C.cgstPaise, L.cgstPaise); u.cgst.cgstPaise = x; C.cgstPaise -= x; L.cgstPaise -= x;
  x = min(C.sgstPaise, L.sgstPaise); u.sgst.sgstPaise = x; C.sgstPaise -= x; L.sgstPaise -= x;
  x = min(C.cgstPaise, L.igstPaise); u.cgst.igstPaise = x; C.cgstPaise -= x; L.igstPaise -= x;
  x = min(C.sgstPaise, L.igstPaise); u.sgst.igstPaise = x; C.sgstPaise -= x; L.igstPaise -= x;
  return { utilised: u, cashPayable: L, creditCarriedForward: C, netPayablePaise: L.cgstPaise + L.sgstPaise + L.igstPaise };
}
