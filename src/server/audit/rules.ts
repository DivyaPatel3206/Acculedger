/**
 * Audit Intelligence — transparent, configurable rules. Pure (no I/O), deterministic, unit-tested.
 *
 * Two kinds of finding, kept apart everywhere:
 *  - DETERMINISTIC: an arithmetic, format or consistency error that can be checked exactly from the record.
 *  - STATISTICAL: an unusual value or pattern relative to the business's own history. Only evaluated when enough
 *    history exists; it is a prompt to look, never evidence of wrongdoing.
 * No rule concludes fraud. Every finding carries the facts it used, what evidence is missing and the affected records.
 */
import { createHash } from "node:crypto";
import { gstinChecksumOk, GSTIN_RE } from "@/lib/validation/india";

export type Severity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";
export type Detection = "DETERMINISTIC" | "STATISTICAL";
export type Fact = { label: string; value: string; expected?: string };
export type Affected = { type: "invoice" | "payment" | "party" | "shared_transaction" | "dispute"; id: string; label: string; href?: string };
export type Finding = {
  ruleId: string; ruleVersion: number; detection: Detection; severity: Severity; kind: string;
  title: string; why: string; facts: Fact[]; missingEvidence: string[]; affected: Affected[];
  entity: { type: "invoice"; id: string }; fingerprint: string;
};

export type ItemFacts = { lineNo: number; description: string; quantity: string; unitPricePaise: bigint; discountPaise: bigint; taxRateBp: number; taxablePaise: bigint; taxPaise: bigint; totalPaise: bigint };
export type PaymentFacts = { id: string; direction: "IN" | "OUT"; status: string; amountPaise: bigint; reversed: boolean; reconciliation: string | null; createdAt: string };
export type InvoiceFacts = {
  id: string; kind: "SALES" | "PURCHASE"; number: string; status: string; issueDate: string; dueDate: string | null; createdAt: string;
  sellerName: string | null; sellerGstin: string; buyerName: string | null; buyerGstin: string | null;
  placeOfSupplyState: string | null; supplyType: string | null;
  subtotalPaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint; otherChargesPaise: bigint; taxPaise: bigint; totalPaise: bigint;
  paidPaise: bigint; creditedPaise: bigint;
  partyKey: string; partyLabel: string; partyGstinOnFile: string | null; partyId: string | null;
  items: ItemFacts[]; payments: PaymentFacts[];
  shared: { id: string; status: string; snapshotTotalPaise: bigint | null; openCases: { id: string; ageDays: number; category: string }[] } | null;
};
export type OrgFacts = { gstin: string | null; stateCode: string | null };
export type RuleParams = Record<string, number>;
export type RuleContext = { org: OrgFacts; today: string; all: readonly InvoiceFacts[]; byParty: Map<string, InvoiceFacts[]>; byKind: Map<string, InvoiceFacts[]> };
export type Rule = {
  id: string; version: number; detection: Detection; defaultSeverity: Severity; title: string; description: string;
  params: RuleParams; evaluate: (inv: InvoiceFacts, ctx: RuleContext, p: RuleParams, sev: Severity) => Finding[];
};

const LIVE = new Set(["ISSUED", "PARTIALLY_PAID", "PAID"]);
const SETTLED = new Set(["CAPTURED", "MANUALLY_RECORDED"]);
const GST_SLABS_BP = new Set([0, 10, 25, 150, 300, 500, 1200, 1800, 2800]);
const rs = (p: bigint) => { const neg = p < 0n, a = neg ? -p : p; return `${neg ? "−" : ""}₹${(a / 100n).toLocaleString("en-IN")}.${String(a % 100n).padStart(2, "0")}`; };
const abs = (x: bigint) => (x < 0n ? -x : x);
const days = (a: string, b: string) => Math.round((Date.parse(`${b.slice(0, 10)}T00:00:00Z`) - Date.parse(`${a.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
const href = (i: InvoiceFacts) => `/${i.kind === "SALES" ? "sales" : "purchases"}?invoice=${i.id}`;
const invRef = (i: InvoiceFacts): Affected => ({ type: "invoice", id: i.id, label: `${i.kind === "SALES" ? "Sales" : "Purchase"} invoice ${i.number}`, href: href(i) });
export const normNumber = (n: string) => n.toUpperCase().replace(/[\s\-_/.]/g, "").replace(/^0+(?=\d)/, "");
const live = (i: InvoiceFacts) => LIVE.has(i.status);

function finding(rule: Pick<Rule, "id" | "version" | "detection">, inv: InvoiceFacts, sev: Severity, f: Omit<Finding, "ruleId" | "ruleVersion" | "detection" | "severity" | "entity" | "fingerprint" | "affected"> & { affected?: Affected[]; key?: string; group?: string[] }): Finding {
  // Group findings (duplicates) are keyed on the sorted member ids so the group yields ONE alert, whichever member is evaluated.
  return {
    ruleId: rule.id, ruleVersion: rule.version, detection: rule.detection, severity: sev, kind: f.kind, title: f.title, why: f.why, facts: f.facts,
    missingEvidence: f.missingEvidence, affected: [invRef(inv), ...(f.affected ?? [])], entity: { type: "invoice", id: inv.id },
    fingerprint: f.group ? `${rule.id}:group:${[...f.group].sort().join(",")}` : `${rule.id}:${inv.id}${f.key ? `:${f.key}` : ""}`,
  };
}
/** Robust centre/spread: median and 1.4826 × median absolute deviation. */
export function robust(values: readonly number[]) {
  const s = [...values].sort((a, b) => a - b), n = s.length;
  const med = (a: number[]) => (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2);
  if (!n) return { median: 0, mad: 0 };
  const m = med(s);
  return { median: m, mad: 1.4826 * med(s.map((v) => Math.abs(v - m)).sort((a, b) => a - b)) };
}
/** Content fingerprint for duplicate detection: same counterparty, date, amount and lines, ignoring the number. */
export function contentFingerprint(i: InvoiceFacts) {
  const body = [i.kind, i.partyKey, i.issueDate, i.totalPaise.toString(), ...i.items.map((x) => `${x.description.trim().toLowerCase()}|${x.quantity}|${x.unitPricePaise}`)].join("\n");
  return createHash("sha256").update(body).digest("hex");
}

export const RULES: readonly Rule[] = [
  {
    id: "DUP.INVOICE_NUMBER", version: 1, detection: "DETERMINISTIC", defaultSeverity: "HIGH", params: {},
    title: "Duplicate invoice number", description: "Another live invoice from the same counterparty has the same number (ignoring spaces, dashes and case).",
    evaluate(inv, ctx, _p, sev) {
      if (!live(inv)) return [];
      const n = normNumber(inv.number);
      const dups = (ctx.byParty.get(`${inv.kind}|${inv.partyKey}`) ?? []).filter((o) => o.id !== inv.id && live(o) && normNumber(o.number) === n);
      if (!dups.length) return [];
      const sameAmount = dups.some((d) => d.totalPaise === inv.totalPaise);
      const bothPaid = sameAmount && inv.paidPaise > 0n && dups.some((d) => d.totalPaise === inv.totalPaise && d.paidPaise > 0n);
      return [finding(this, inv, bothPaid ? "CRITICAL" : sev, {
        kind: "DUPLICATE", group: [inv.id, ...dups.map((d) => d.id)],
        title: `Invoice number ${inv.number} appears ${dups.length + 1} times for ${inv.partyLabel}`,
        why: `Live invoices with the same counterparty and invoice number ${sameAmount ? "and the same total " : ""}may be a duplicate entry${bothPaid ? ", and both have payments recorded (possible double payment)" : ""}.`,
        facts: [{ label: "Invoice number", value: inv.number }, { label: "Counterparty", value: inv.partyLabel }, ...dups.map((d) => ({ label: `Other invoice ${d.number}`, value: `${rs(d.totalPaise)} on ${d.issueDate}, ${d.status.toLowerCase()}` })), { label: "This invoice", value: `${rs(inv.totalPaise)} on ${inv.issueDate}` }],
        missingEvidence: ["Original documents of both invoices", "Confirmation from the counterparty whether one or two supplies took place"],
        affected: dups.map(invRef),
      })];
    },
  },
  {
    id: "DUP.CONTENT", version: 1, detection: "DETERMINISTIC", defaultSeverity: "HIGH", params: {},
    title: "Duplicate invoice content", description: "Another live invoice has identical counterparty, date, total and line items but a different number.",
    evaluate(inv, ctx, _p, sev) {
      if (!live(inv) || !inv.items.length) return [];
      const fp = contentFingerprint(inv);
      const dups = (ctx.byParty.get(`${inv.kind}|${inv.partyKey}`) ?? []).filter((o) => o.id !== inv.id && live(o) && normNumber(o.number) !== normNumber(inv.number) && o.totalPaise === inv.totalPaise && contentFingerprint(o) === fp);
      if (!dups.length) return [];
      return [finding(this, inv, sev, {
        kind: "DUPLICATE", group: [inv.id, ...dups.map((d) => d.id)],
        title: `Same content as ${dups.map((d) => d.number).join(", ")}`,
        why: "Two invoices with different numbers but the same counterparty, date, amount and items can be a re-keyed duplicate of one supply.",
        facts: [{ label: "Content fingerprint (SHA-256)", value: fp.slice(0, 16) + "…" }, { label: "Total", value: rs(inv.totalPaise) }, { label: "Date", value: inv.issueDate }, { label: "Matching invoices", value: dups.map((d) => d.number).join(", ") }],
        missingEvidence: ["Delivery notes or orders showing whether there were two supplies"], affected: dups.map(invRef),
      })];
    },
  },
  {
    id: "DUP.REPEATED_AMOUNT", version: 1, detection: "STATISTICAL", defaultSeverity: "MEDIUM", params: { windowDays: 7, minTotalRupees: 1000 },
    title: "Repeated amount to the same counterparty", description: "Same total billed to/by the same counterparty again within a short window.",
    evaluate(inv, ctx, p, sev) {
      if (!live(inv) || inv.totalPaise < BigInt(p.minTotalRupees * 100)) return [];
      const fp = contentFingerprint(inv);
      const rep = (ctx.byParty.get(`${inv.kind}|${inv.partyKey}`) ?? []).filter((o) => o.id !== inv.id && live(o) && o.totalPaise === inv.totalPaise && Math.abs(days(o.issueDate, inv.issueDate)) <= p.windowDays && normNumber(o.number) !== normNumber(inv.number) && contentFingerprint(o) !== fp);
      if (!rep.length) return [];
      return [finding(this, inv, sev, {
        kind: "PATTERN", group: [inv.id, ...rep.map((d) => d.id)],
        title: `${rs(inv.totalPaise)} billed ${rep.length + 1} times within ${p.windowDays} days`,
        why: "Identical amounts in quick succession are often legitimate (fixed-price supplies) but are also how duplicate billing appears. This is a pattern, not an error.",
        facts: [{ label: "Amount", value: rs(inv.totalPaise) }, ...rep.map((d) => ({ label: `Invoice ${d.number}`, value: d.issueDate }))],
        missingEvidence: ["Purchase orders or delivery records for each invoice"], affected: rep.map(invRef),
      })];
    },
  },
  {
    id: "GST.ARITHMETIC", version: 1, detection: "DETERMINISTIC", defaultSeverity: "HIGH", params: { tolerancePaise: 100 },
    title: "GST totals do not add up", description: "Header tax vs CGST+SGST+IGST, header vs line totals, and subtotal vs line taxable values.",
    evaluate(inv, _c, p, sev) {
      const t = BigInt(p.tolerancePaise), out: Fact[] = [];
      const heads = inv.cgstPaise + inv.sgstPaise + inv.igstPaise;
      if (inv.taxPaise > 0n && heads === 0n) out.push({ label: "Tax heads", value: "CGST/SGST/IGST all zero", expected: `split of ${rs(inv.taxPaise)}` });
      else if (heads !== inv.taxPaise) out.push({ label: "CGST + SGST + IGST", value: rs(heads), expected: rs(inv.taxPaise) });
      if (inv.items.length) {
        const lt = inv.items.reduce((s, x) => s + x.taxPaise, 0n), lx = inv.items.reduce((s, x) => s + x.taxablePaise, 0n);
        if (abs(lt - inv.taxPaise) > t) out.push({ label: "Sum of line tax", value: rs(lt), expected: rs(inv.taxPaise) });
        if (abs(lx + inv.otherChargesPaise - inv.subtotalPaise) > t) out.push({ label: "Sum of line taxable values + other charges", value: rs(lx + inv.otherChargesPaise), expected: rs(inv.subtotalPaise) });
      }
      if (inv.subtotalPaise + inv.taxPaise !== inv.totalPaise) out.push({ label: "Subtotal + tax", value: rs(inv.subtotalPaise + inv.taxPaise), expected: rs(inv.totalPaise) });
      if (!out.length) return [];
      return [finding(this, inv, sev, { kind: "GST_ARITHMETIC", title: `GST arithmetic mismatch on ${inv.number}`, why: "The invoice's own figures are inconsistent; tax reported from it may be wrong.", facts: out, missingEvidence: ["The original invoice document", "Whether a corrected invoice or credit note exists"] })];
    },
  },
  {
    id: "GST.RATE", version: 1, detection: "DETERMINISTIC", defaultSeverity: "MEDIUM", params: { tolerancePaise: 2 },
    title: "Line tax does not match its rate", description: "Each line's tax equals taxable × rate (± rounding); rate must be a GST slab.",
    evaluate(inv, _c, p, sev) {
      const out: Fact[] = [];
      for (const x of inv.items) {
        if (!GST_SLABS_BP.has(x.taxRateBp)) out.push({ label: `Line ${x.lineNo} rate`, value: `${x.taxRateBp / 100}%`, expected: "a GST slab (0, 0.1, 0.25, 1.5, 3, 5, 12, 18 or 28%)" });
        const exp = (x.taxablePaise * BigInt(x.taxRateBp) + 5000n) / 10000n;
        if (abs(exp - x.taxPaise) > BigInt(p.tolerancePaise) + 1n) out.push({ label: `Line ${x.lineNo} tax (${x.description.slice(0, 40)})`, value: rs(x.taxPaise), expected: `${rs(exp)} at ${x.taxRateBp / 100}% of ${rs(x.taxablePaise)}` });
      }
      if (!out.length) return [];
      return [finding(this, inv, sev, { kind: "TAX_CALCULATION", title: `Tax calculation differs from the stated rate on ${inv.number}`, why: "Line tax should equal taxable value × GST rate (allowing for rounding).", facts: out, missingEvidence: ["HSN/SAC and the applicable rate for each line", "Whether a cess or special scheme applies"] })];
    },
  },
  {
    id: "GST.SUPPLY_TYPE", version: 1, detection: "DETERMINISTIC", defaultSeverity: "MEDIUM", params: {},
    title: "CGST/SGST vs IGST inconsistent with place of supply", description: "Intra-state supplies carry equal CGST and SGST; inter-state supplies carry IGST.",
    evaluate(inv, ctx, _p, sev) {
      const supplier = inv.kind === "SALES" ? ctx.org.stateCode ?? inv.sellerGstin.slice(0, 2) : inv.sellerGstin.slice(0, 2);
      const pos = inv.placeOfSupplyState ?? (inv.kind === "PURCHASE" ? ctx.org.stateCode : inv.buyerGstin?.slice(0, 2)) ?? null;
      const out: Fact[] = [];
      if (inv.cgstPaise !== inv.sgstPaise) out.push({ label: "CGST vs SGST", value: `${rs(inv.cgstPaise)} vs ${rs(inv.sgstPaise)}`, expected: "equal" });
      if (supplier && pos && /^\d{2}$/.test(supplier) && /^\d{2}$/.test(pos)) {
        if (supplier === pos && inv.igstPaise > 0n) out.push({ label: "Supply", value: `intra-state (${supplier}) with IGST ${rs(inv.igstPaise)}`, expected: "CGST + SGST" });
        if (supplier !== pos && inv.cgstPaise + inv.sgstPaise > 0n) out.push({ label: "Supply", value: `inter-state (${supplier} → ${pos}) with CGST/SGST`, expected: "IGST" });
      }
      if (!out.length) return [];
      return [finding(this, inv, sev, { kind: "TAX_CALCULATION", title: `Tax heads do not match the supply type on ${inv.number}`, why: "Charging the wrong tax head can make input tax credit unavailable to the buyer.", facts: out, missingEvidence: ["Place of supply as printed on the invoice", "Whether the buyer is in an SEZ or the supply is an export"] })];
    },
  },
  {
    id: "LINE.MATH", version: 1, detection: "DETERMINISTIC", defaultSeverity: "MEDIUM", params: { tolerancePaise: 100 },
    title: "Quantity × price ≠ line value", description: "Each line's taxable value equals quantity × unit price − discount (± tolerance).",
    evaluate(inv, _c, p, sev) {
      const out: Fact[] = [];
      for (const x of inv.items) {
        const [w, f = ""] = x.quantity.split("."), q1000 = BigInt(w) * 1000n + BigInt((f + "000").slice(0, 3));
        const exp = (q1000 * x.unitPricePaise + 500n) / 1000n - x.discountPaise;
        if (abs(exp - x.taxablePaise) > BigInt(p.tolerancePaise)) out.push({ label: `Line ${x.lineNo} (${x.description.slice(0, 40)})`, value: rs(x.taxablePaise), expected: `${x.quantity} × ${rs(x.unitPricePaise)}${x.discountPaise ? ` − ${rs(x.discountPaise)}` : ""} = ${rs(exp)}` });
        if (x.taxablePaise + x.taxPaise !== x.totalPaise) out.push({ label: `Line ${x.lineNo} total`, value: rs(x.totalPaise), expected: rs(x.taxablePaise + x.taxPaise) });
      }
      if (!out.length) return [];
      return [finding(this, inv, sev, { kind: "LINE_MATH", title: `Line values do not match quantity × price on ${inv.number}`, why: "A line value that differs from quantity × price is usually an entry or OCR error, sometimes an undisclosed discount or charge.", facts: out, missingEvidence: ["The original invoice document", "Agreed price list or order"] })];
    },
  },
  {
    id: "GSTIN.INVALID", version: 1, detection: "DETERMINISTIC", defaultSeverity: "MEDIUM", params: {},
    title: "Missing or invalid GSTIN", description: "Counterparty GSTIN missing where tax is charged (purchases) or failing format/checksum.",
    evaluate(inv, _c, _p, sev) {
      const g = inv.kind === "PURCHASE" ? inv.sellerGstin : inv.buyerGstin ?? "";
      const out: Fact[] = [];
      let s = sev;
      if (!g) {
        if (inv.kind === "PURCHASE" && inv.taxPaise > 0n) { out.push({ label: "Supplier GSTIN", value: "missing", expected: "15-character GSTIN" }); s = "HIGH"; }
      } else if (!GSTIN_RE.test(g)) out.push({ label: inv.kind === "PURCHASE" ? "Supplier GSTIN" : "Buyer GSTIN", value: g, expected: "valid GSTIN format" });
      else if (!gstinChecksumOk(g)) out.push({ label: inv.kind === "PURCHASE" ? "Supplier GSTIN" : "Buyer GSTIN", value: g, expected: "valid check character" });
      if (!out.length) return [];
      return [finding(this, inv, s, { kind: "GSTIN", title: `${inv.kind === "PURCHASE" ? "Supplier" : "Buyer"} GSTIN problem on ${inv.number}`, why: inv.kind === "PURCHASE" ? "Input tax credit generally needs a valid supplier GSTIN on the invoice." : "A B2B invoice with an invalid buyer GSTIN may not reach the buyer's GSTR-2B.", facts: out, missingEvidence: ["GSTIN as printed on the original document", "GSTIN check against the official registry (a format check is not a registration check)"] })];
    },
  },
  {
    id: "IDENTITY.MISMATCH", version: 1, detection: "DETERMINISTIC", defaultSeverity: "HIGH", params: {},
    title: "Buyer/seller identity mismatch", description: "Invoice GSTIN differs from our registered GSTIN, or from the counterparty's GSTIN on file.",
    evaluate(inv, ctx, _p, sev) {
      const out: Fact[] = [];
      const ours = ctx.org.gstin, ourOnInvoice = inv.kind === "SALES" ? inv.sellerGstin : inv.buyerGstin;
      if (ours && ourOnInvoice && ourOnInvoice !== ours) out.push({ label: inv.kind === "SALES" ? "Seller GSTIN on invoice" : "Buyer GSTIN on invoice", value: ourOnInvoice, expected: `our GSTIN ${ours}` });
      const theirs = inv.kind === "SALES" ? inv.buyerGstin : inv.sellerGstin;
      if (inv.partyGstinOnFile && theirs && theirs !== inv.partyGstinOnFile) out.push({ label: "Counterparty GSTIN", value: theirs, expected: `${inv.partyLabel} on file: ${inv.partyGstinOnFile}` });
      if (!out.length) return [];
      return [finding(this, inv, sev, { kind: "IDENTITY", title: `Party identity does not match on ${inv.number}`, why: "The invoice names a different GSTIN than the business or counterparty record. It may be addressed to another entity or linked to the wrong party.", facts: out, missingEvidence: ["The original document", "Whether the party has more than one registration"] })];
    },
  },
  {
    id: "PAYMENT.BALANCE", version: 1, detection: "DETERMINISTIC", defaultSeverity: "HIGH", params: {},
    title: "Payment status inconsistent with invoice balance", description: "Recorded paid amount vs settled payments, and invoice status vs balance.",
    evaluate(inv, _c, _p, sev) {
      const dir = inv.kind === "SALES" ? "IN" : "OUT";
      const settled = inv.payments.filter((x) => x.direction === dir && SETTLED.has(x.status) && !x.reversed).reduce((s, x) => s + x.amountPaise, 0n);
      const open = inv.totalPaise - inv.paidPaise - inv.creditedPaise, out: Fact[] = [];
      if (settled !== inv.paidPaise) out.push({ label: "Paid amount on invoice", value: rs(inv.paidPaise), expected: `${rs(settled)} from settled, non-reversed payments` });
      if (inv.status === "PAID" && open > 0n) out.push({ label: "Status", value: "PAID", expected: `balance ${rs(open)} still open` });
      if (inv.status === "ISSUED" && inv.paidPaise > 0n) out.push({ label: "Status", value: "ISSUED", expected: "PARTIALLY_PAID or PAID (payments exist)" });
      if (["DRAFT", "VOID", "CANCELLED"].includes(inv.status) && settled > 0n) out.push({ label: "Status", value: inv.status, expected: `no settled payments (found ${rs(settled)})` });
      if (!out.length) return [];
      return [finding(this, inv, sev, { kind: "PAYMENT", title: `Payments do not reconcile with ${inv.number}`, why: "The invoice's recorded payment state differs from the payment records linked to it.", facts: out, missingEvidence: ["Bank statement lines for the payments", "Provider settlement report for online payments"], affected: inv.payments.map((x) => ({ type: "payment" as const, id: x.id, label: `${x.direction === "IN" ? "Receipt" : "Payment"} ${rs(x.amountPaise)} (${x.status.toLowerCase()}${x.reversed ? ", reversed" : ""})`, href: "/payments" })) })];
    },
  },
  {
    id: "STAT.LARGE_VALUE", version: 1, detection: "STATISTICAL", defaultSeverity: "MEDIUM", params: { minHistory: 10, robustZ: 6, minMultiple: 3, partyMinHistory: 5, partyMultiple: 5 },
    title: "Unusually large transaction", description: "Total far above the business's (or counterparty's) usual invoice value, using median and MAD.",
    evaluate(inv, ctx, p, sev) {
      if (!live(inv)) return [];
      const x = Number(inv.totalPaise);
      const hist = (ctx.byKind.get(inv.kind) ?? []).filter((o) => o.id !== inv.id && live(o) && o.issueDate < inv.issueDate).map((o) => Number(o.totalPaise));
      const ph = (ctx.byParty.get(`${inv.kind}|${inv.partyKey}`) ?? []).filter((o) => o.id !== inv.id && live(o) && o.issueDate < inv.issueDate).map((o) => Number(o.totalPaise));
      const out: Fact[] = [];
      if (hist.length >= p.minHistory) {
        const { median, mad } = robust(hist), z = mad > 0 ? (x - median) / mad : x > median ? Infinity : 0;
        if (z >= p.robustZ && x >= median * p.minMultiple) out.push({ label: `Compared with ${hist.length} earlier ${inv.kind.toLowerCase()} invoices`, value: rs(inv.totalPaise), expected: `typical ${rs(BigInt(Math.round(median)))} (robust z = ${Number.isFinite(z) ? z.toFixed(1) : "∞"})` });
      }
      if (ph.length >= p.partyMinHistory) {
        const { median } = robust(ph);
        if (median > 0 && x >= median * p.partyMultiple) out.push({ label: `Compared with ${ph.length} earlier invoices with ${inv.partyLabel}`, value: rs(inv.totalPaise), expected: `typical ${rs(BigInt(Math.round(median)))} (${(x / median).toFixed(1)}×)` });
      }
      if (!out.length) return [];
      return [finding(this, inv, x >= (robust(hist).median || Infinity) * 10 ? "HIGH" : sev, { kind: "ANOMALY", title: `${inv.number} is much larger than usual`, why: "Statistical anomaly relative to this business's own history. Large one-off orders are common; this is a prompt to confirm, not evidence of a problem.", facts: out, missingEvidence: ["Purchase order or contract for this transaction", "Delivery/acceptance evidence"] })];
    },
  },
  {
    id: "STAT.TIMING", version: 1, detection: "STATISTICAL", defaultSeverity: "LOW", params: { backdateDays: 180, burstCount: 5, minHistoryDays: 60 },
    title: "Unusual timing", description: "Future-dated, heavily back-dated, or a burst of invoices to one counterparty on one day (when history exists).",
    evaluate(inv, ctx, p, sev) {
      const out: Fact[] = [];
      let s = sev;
      if (inv.issueDate > ctx.today) { out.push({ label: "Issue date", value: inv.issueDate, expected: `not after today (${ctx.today})` }); s = "MEDIUM"; }
      const lag = days(inv.issueDate, inv.createdAt);
      if (lag > p.backdateDays) out.push({ label: "Recorded", value: `${lag} days after the issue date`, expected: `within ${p.backdateDays} days` });
      const party = ctx.byParty.get(`${inv.kind}|${inv.partyKey}`) ?? [];
      const sameDay = party.filter((o) => o.issueDate === inv.issueDate && live(o));
      const span = party.length ? days(party.reduce((m, o) => (o.issueDate < m ? o.issueDate : m), inv.issueDate), inv.issueDate) : 0;
      if (live(inv) && sameDay.length >= p.burstCount && span >= p.minHistoryDays) {
        const perDay = new Map<string, number>();
        for (const o of party) if (o.issueDate !== inv.issueDate && live(o)) perDay.set(o.issueDate, (perDay.get(o.issueDate) ?? 0) + 1);
        const usual = Math.max(0, ...perDay.values());
        if (sameDay.length > usual * 2) out.push({ label: `Invoices with ${inv.partyLabel} on ${inv.issueDate}`, value: String(sameDay.length), expected: `at most ${usual} on any other day` });
      }
      if (!out.length) return [];
      return [finding(this, inv, s, { kind: "TIMING", key: inv.issueDate, title: `Unusual timing for ${inv.number}`, why: "Dates outside normal patterns can come from data-entry mistakes, delayed bookkeeping or split billing. Pattern only.", facts: out, missingEvidence: ["Why the invoice was recorded on this date", "Delivery dates"] })];
    },
  },
  {
    id: "DISPUTE.MISMATCH", version: 1, detection: "DETERMINISTIC", defaultSeverity: "MEDIUM", params: { staleCaseDays: 14 },
    title: "Dispute / reconciliation mismatch", description: "Invoice changed after it was shared, paid while disputed, or a dispute left open too long; payments awaiting reconciliation.",
    evaluate(inv, _c, p, sev) {
      const out: Fact[] = [], aff: Affected[] = [];
      let s = sev;
      const sh = inv.shared;
      if (sh) {
        aff.push({ type: "shared_transaction", id: sh.id, label: `Shared transaction (${sh.status.toLowerCase().replace("_", " ")})`, href: "/transactions" });
        if (sh.snapshotTotalPaise != null && sh.snapshotTotalPaise !== inv.totalPaise) { out.push({ label: "Total now vs total shared with buyer", value: rs(inv.totalPaise), expected: rs(sh.snapshotTotalPaise) }); s = "HIGH"; }
        if (sh.openCases.length && inv.status === "PAID") out.push({ label: "Status", value: "PAID", expected: "dispute resolved before settlement" });
        for (const c of sh.openCases.filter((x) => x.ageDays >= p.staleCaseDays)) { out.push({ label: `Open ${c.category.toLowerCase().replace("_", " ")} dispute`, value: `${c.ageDays} days`, expected: `resolved within ${p.staleCaseDays} days` }); aff.push({ type: "dispute", id: c.id, label: "Dispute case", href: `/disputes/${c.id}` }); }
      }
      const stuck = inv.payments.filter((x) => x.reconciliation === "NEEDS_REVIEW");
      if (stuck.length) out.push({ label: "Payments awaiting reconciliation review", value: String(stuck.length), expected: "0" });
      if (!out.length) return [];
      return [finding(this, inv, s, { kind: "DISPUTE", title: `Reconciliation issue on ${inv.number}`, why: "Buyer and seller records or payment records disagree and are not yet reconciled.", facts: out, missingEvidence: ["Buyer's confirmation of the final amount", "Outcome of the dispute"], affected: aff })];
    },
  },
];

export type RuleSetting = { enabled: boolean; severity?: Severity | null; params?: RuleParams };
/** Runs every enabled rule over every invoice. Settings may disable rules, override severity and thresholds. */
export function evaluateAll(invoices: readonly InvoiceFacts[], org: OrgFacts, today: string, settings: Record<string, RuleSetting> = {}): Finding[] {
  const byParty = new Map<string, InvoiceFacts[]>(), byKind = new Map<string, InvoiceFacts[]>();
  for (const i of invoices) {
    const k = `${i.kind}|${i.partyKey}`;
    byParty.set(k, [...(byParty.get(k) ?? []), i]);
    byKind.set(i.kind, [...(byKind.get(i.kind) ?? []), i]);
  }
  const ctx: RuleContext = { org, today, all: invoices, byParty, byKind };
  const out = new Map<string, Finding>();
  for (const r of RULES) {
    const s = settings[r.id];
    if (s && !s.enabled) continue;
    const params = { ...r.params, ...(s?.params ?? {}) };
    for (const inv of invoices) for (const f of r.evaluate.call(r, inv, ctx, params, s?.severity ?? r.defaultSeverity)) {
      const prev = out.get(f.fingerprint);
      if (!prev) out.set(f.fingerprint, f); // pairwise rules report once per group (fingerprint keyed on the group)
    }
  }
  return [...out.values()];
}
export const SEVERITY_ORDER: Record<Severity, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 };
