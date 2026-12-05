import "server-only";
import { randomUUID } from "node:crypto";
import { getEnv } from "@/lib/env";
import { withTenant, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { gstinChecksumOk } from "@/lib/validation/india";
import { localDate } from "@/server/reminders/plan";
import { mockKyb, rateSupplier, validateListing, type RatingInputs } from "./simulation";

/**
 * Supplier ratings and SIMULATED funding / investment. No real money, payouts, escrow, lending or securities.
 * Funding and investment are refused unless FEATURE_FUNDING_ENABLED / FEATURE_INVESTMENT_ENABLED are true
 * (both default false), and remain simulations even when enabled.
 */
const DISABLED = (what: string) => new RuleError(`${what} is disabled (simulation prototype; enable only for demos — real activation needs legal/regulatory and provider review).`, "P0001");
const fundingOn = () => getEnv().FEATURE_FUNDING_ENABLED, investOn = () => getEnv().FEATURE_INVESTMENT_ENABLED;
const noAuditor = (a: Actor) => { if (a.persona === "AUDITOR") throw new RuleError("Auditors have read-only access.", "42501"); };

// ───────────── Supplier ratings (transparent; available without the feature flags) ─────────────
async function ratingInputs(tx: Tx, orgId: string, supplierId: string, today: string): Promise<RatingInputs & { gstin: string | null; periodStart: string | null }> {
  const s = await tx.supplier.findFirst({ where: { id: supplierId, orgId }, select: { id: true, gstin: true } });
  if (!s) throw new NotFoundDbError();
  const [r] = await tx.$queryRaw<{ n: number; disputed: number; credited: bigint; purchased: bigint; onTime: number; late: number; first: Date | null; alerts: number }[]>`
    WITH inv AS (SELECT v.* FROM invoices v WHERE v."orgId" = ${orgId}::uuid AND v.kind = 'PURCHASE' AND v."supplierId" = ${supplierId}::uuid AND v.status::text IN ('ISSUED','PARTIALLY_PAID','PAID'))
    SELECT (SELECT count(*)::int FROM inv) AS n,
           (SELECT count(DISTINCT t."invoiceId")::int FROM transactions t JOIN shared_transactions st ON st.id = t."sharedTransactionId" WHERE t."invoiceId" IN (SELECT id FROM inv) AND (st.status = 'DISPUTED' OR EXISTS (SELECT 1 FROM discrepancy_cases c WHERE c."sharedTransactionId" = st.id))) AS disputed,
           (SELECT COALESCE(sum("creditedPaise"), 0)::bigint FROM inv) AS credited, (SELECT COALESCE(sum("totalPaise"), 0)::bigint FROM inv) AS purchased,
           (SELECT count(*)::int FROM inv i WHERE status = 'PAID' AND "dueDate" IS NOT NULL AND (SELECT max(COALESCE(p."receivedAt", p."createdAt"))::date FROM payments p WHERE p."invoiceId" = i.id AND p.status::text IN ('CAPTURED','MANUALLY_RECORDED') AND p."reversedAt" IS NULL) <= "dueDate") AS "onTime",
           (SELECT count(*)::int FROM inv i WHERE status = 'PAID' AND "dueDate" IS NOT NULL AND (SELECT max(COALESCE(p."receivedAt", p."createdAt"))::date FROM payments p WHERE p."invoiceId" = i.id AND p.status::text IN ('CAPTURED','MANUALLY_RECORDED') AND p."reversedAt" IS NULL) > "dueDate") AS late,
           (SELECT min("issueDate") FROM inv) AS first,
           (SELECT count(*)::int FROM risk_alerts a WHERE a."orgId" = ${orgId}::uuid AND a."entityType" = 'invoice' AND a."entityId" IN (SELECT id FROM inv) AND a.status::text IN ('OPEN','INVESTIGATING') AND a.severity::text IN ('HIGH','CRITICAL')) AS alerts`;
  const months = r.first ? Math.max(0, Math.round((Date.parse(today) - r.first.getTime()) / (30.44 * 86_400_000))) : 0;
  return { invoices: r.n, disputed: r.disputed, creditNotesPaise: r.credited, purchasedPaise: r.purchased, paidOnTime: r.onTime, paidLate: r.late, gstinValid: !!s.gstin && gstinChecksumOk(s.gstin), openHighAlerts: r.alerts, monthsActive: months, gstin: s.gstin, periodStart: r.first?.toISOString().slice(0, 10) ?? null };
}
/** Computes and appends a rating (history is kept; ratings are never edited). */
export async function rateSupplierNow(actor: Actor, orgId: string, supplierId: string) {
  assertCan(actor, "parties:write", { orgId }); assertCan(actor, "purchases:read", { orgId }); noAuditor(actor);
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const inp = await ratingInputs(tx, orgId, supplierId, today);
    const r = rateSupplier(inp);
    const { gstin: _g, periodStart, ...inputs } = inp;
    const row = await tx.supplierRating.create({ data: {
      orgId, supplierId, score: r.stars, factors: JSON.parse(JSON.stringify(r.factors)), method: r.method, dataSource: "acculedger_records",
      inputs: JSON.parse(JSON.stringify({ ...inputs, points: r.points, sufficient: r.sufficient, note: r.note }, (_, x) => (typeof x === "bigint" ? x.toString() : x))),
      periodStart: periodStart ? new Date(`${periodStart}T00:00:00Z`) : null, periodEnd: new Date(`${today}T00:00:00Z`), createdBy: actor.userId,
    } });
    await recordAudit(tx, { orgId, actor, action: "supplier_rating.computed", entityType: "supplier", entityId: supplierId, after: { stars: r.stars, points: r.points, method: r.method, sufficient: r.sufficient } });
    return row;
  });
}
export async function listRatings(actor: Actor, orgId: string) {
  assertCan(actor, "parties:read", { orgId }); assertCan(actor, "purchases:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => ({
    suppliers: await tx.supplier.findMany({ where: { orgId }, orderBy: { name: "asc" }, take: 200, select: { id: true, name: true } }),
    ratings: await tx.supplierRating.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take: 400 }),
  }));
}

// ───────────── Funding requests (simulated) ─────────────
export async function createFundingRequest(actor: Actor, orgId: string, i: { title: string; amountPaise: bigint; purpose: string; supplierId?: string | null }) {
  if (!fundingOn()) throw DISABLED("Funding");
  assertCan(actor, "funding:write", { orgId }); noAuditor(actor);
  if (i.amountPaise <= 0n || i.amountPaise > 100_000_000_000n) throw new RuleError("Amount must be between ₹0.01 and ₹100 crore (simulated).", "23514");
  if (i.purpose.trim().length < 10) throw new RuleError("Describe the purpose (at least 10 characters).", "23514");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.fundingRequest.create({ data: { orgId, title: i.title.trim().slice(0, 120) || "Funding request", amountPaise: i.amountPaise, purpose: i.purpose.trim().slice(0, 2000), supplierId: i.supplierId ?? null, createdBy: actor.userId } });
    await recordAudit(tx, { orgId, actor, action: "sim.funding_request.created", entityType: "funding_request", entityId: r.id, after: { amountPaise: i.amountPaise.toString(), simulated: true } });
    return r;
  });
}
export async function submitFundingRequest(actor: Actor, orgId: string, id: string) {
  if (!fundingOn()) throw DISABLED("Funding");
  assertCan(actor, "funding:write", { orgId }); noAuditor(actor);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const n = await tx.fundingRequest.updateMany({ where: { id, orgId, status: "DRAFT" }, data: { status: "SUBMITTED", submittedAt: new Date(), updatedAt: new Date() } });
    if (!n.count) throw new RuleError("Only draft requests can be submitted.", "23514");
    await recordAudit(tx, { orgId, actor, action: "sim.funding_request.submitted", entityType: "funding_request", entityId: id });
    return { ok: true };
  });
}
/** Simulated review decision by the owner (funding:manage). Approval posts a balanced SIMULATED journal; no money moves. */
export async function reviewFundingRequest(actor: Actor, orgId: string, id: string, d: { decision: "SIM_APPROVED" | "SIM_REJECTED"; note: string }) {
  if (!fundingOn()) throw DISABLED("Funding");
  assertCan(actor, "funding:manage", { orgId }); noAuditor(actor);
  if (d.note.trim().length < 10) throw new RuleError("A review note (at least 10 characters) is required.", "23514");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.fundingRequest.findFirst({ where: { id, orgId } });
    if (!r) throw new NotFoundDbError();
    if (r.status !== "SUBMITTED") throw new RuleError("Only submitted requests can be reviewed.", "23514");
    if (r.createdBy === actor.userId && d.decision === "SIM_APPROVED") throw new RuleError("The requester cannot approve their own request (four-eyes rule, even in simulation).", "42501");
    await tx.fundingRequest.update({ where: { id }, data: { status: d.decision, reviewNote: d.note.trim().slice(0, 2000), reviewedBy: actor.userId, reviewedAt: new Date(), updatedAt: new Date() } });
    if (d.decision === "SIM_APPROVED") {
      const j = await tx.simJournal.create({ data: { orgId, kind: "SIM_FUNDING_APPROVED", idempotencyKey: `funding:${id}`, createdBy: actor.userId } });
      await tx.simulatedLedgerEntry.createMany({ data: [
        { orgId, fundingRequestId: id, journalId: j.id, account: "SIM_FUNDING_RECEIVABLE", debitPaise: r.amountPaise, creditPaise: 0n, memo: "SIMULATION — no funds will arrive" },
        { orgId, fundingRequestId: id, journalId: j.id, account: "SIM_FUNDING_PAYABLE", debitPaise: 0n, creditPaise: r.amountPaise, memo: "SIMULATION — not a loan or obligation" },
      ] });
    }
    await recordAudit(tx, { orgId, actor, action: `sim.funding_request.${d.decision === "SIM_APPROVED" ? "approved" : "rejected"}`, entityType: "funding_request", entityId: id, after: { simulated: true } });
    return { ok: true };
  });
}
export async function listFunding(actor: Actor, orgId: string) {
  assertCan(actor, "funding:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => ({
    requests: await tx.fundingRequest.findMany({ where: { orgId }, orderBy: { createdAt: "desc" }, take: 100 }),
    ledger: await tx.simulatedLedgerEntry.findMany({ where: { orgId, fundingRequestId: { not: null } }, orderBy: { createdAt: "desc" }, take: 100 }),
  }));
}

// ───────────── Investment listings (simulated) ─────────────
export async function createListing(actor: Actor, orgId: string, i: { title: string; description: string; targetPaise: bigint; minCommitmentPaise: bigint; riskDisclosure: string; closesOn: string | null }) {
  if (!investOn()) throw DISABLED("Investment listings");
  assertCan(actor, "investments:manage", { orgId }); noAuditor(actor);
  const problems = validateListing(i, localDate(new Date(), getEnv().APP_TIMEZONE));
  if (problems.length) throw new RuleError(problems.join(" "), "23514");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.investmentOpportunity.create({ data: { orgId, title: i.title.trim(), description: i.description.trim(), targetAmountPaise: i.targetPaise, minCommitmentPaise: i.minCommitmentPaise, riskDisclosure: i.riskDisclosure.trim(), closesOn: i.closesOn ? new Date(`${i.closesOn}T00:00:00Z`) : null, createdBy: actor.userId } });
    await recordAudit(tx, { orgId, actor, action: "sim.listing.created", entityType: "investment_opportunity", entityId: r.id, after: { targetPaise: i.targetPaise.toString(), simulated: true } });
    return r;
  });
}
/** MOCK KYB on the business's own profile data. Recorded as MOCK_*; never presented as verification. */
export async function runMockKyb(actor: Actor, orgId: string, id: string) {
  if (!investOn()) throw DISABLED("Investment listings");
  assertCan(actor, "investments:manage", { orgId }); noAuditor(actor);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const p = await tx.businessProfile.findFirst({ where: { orgId }, select: { legalName: true, gstin: true, panLast4: true } });
    const r = mockKyb({ legalName: p?.legalName ?? null, gstin: p?.gstin ?? null, panLast4: p?.panLast4 ?? null, gstinChecksumOk });
    const n = await tx.investmentOpportunity.updateMany({ where: { id, orgId, publishedAt: null }, data: { kybStatus: r.status, kybCheckedAt: new Date(), updatedAt: new Date() } });
    if (!n.count) throw new RuleError("Only unpublished listings can be checked.", "23514");
    await recordAudit(tx, { orgId, actor, action: "sim.kyb.mock_checked", entityType: "investment_opportunity", entityId: id, after: { status: r.status, provider: "mock", checks: r.checks } });
    return r;
  });
}
export async function publishListing(actor: Actor, orgId: string, id: string) {
  if (!investOn()) throw DISABLED("Investment listings");
  assertCan(actor, "investments:manage", { orgId }); noAuditor(actor);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const o = await tx.investmentOpportunity.findFirst({ where: { id, orgId } });
    if (!o) throw new NotFoundDbError();
    if (o.kybStatus !== "MOCK_PASSED") throw new RuleError("Run the mock KYB check first (it must pass).", "23514");
    if (o.publishedAt) throw new RuleError("Already published.", "23514");
    await tx.investmentOpportunity.update({ where: { id }, data: { publishedAt: new Date(), status: "SUBMITTED", updatedAt: new Date() } });
    await recordAudit(tx, { orgId, actor, action: "sim.listing.published", entityType: "investment_opportunity", entityId: id, after: { simulated: true } });
    return { ok: true };
  });
}
export async function closeListing(actor: Actor, orgId: string, id: string) {
  if (!investOn()) throw DISABLED("Investment listings");
  assertCan(actor, "investments:manage", { orgId }); noAuditor(actor);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const n = await tx.investmentOpportunity.updateMany({ where: { id, orgId, status: { in: ["DRAFT", "SUBMITTED"] } }, data: { status: "CLOSED", updatedAt: new Date() } });
    if (!n.count) throw new RuleError("Listing is already closed.", "23514");
    await recordAudit(tx, { orgId, actor, action: "sim.listing.closed", entityType: "investment_opportunity", entityId: id });
    return { ok: true };
  });
}
/** Simulated interest/commitment from a member of another business (definer function sim_commit, idempotent). */
export async function commitToListing(actor: Actor, orgId: string, i: { opportunityId: string; kind: "INTEREST" | "COMMITMENT"; amountPaise: bigint | null; riskAcknowledged: boolean; idempotencyKey?: string }) {
  if (!investOn()) throw DISABLED("Investment listings");
  assertCan(actor, "investments:read", { orgId }); noAuditor(actor);
  const key = i.idempotencyKey ?? randomUUID();
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [r] = await tx.$queryRaw<{ id: string }[]>`SELECT sim_commit(${i.opportunityId}::uuid, ${i.kind}, ${i.amountPaise}::bigint, ${key}, ${i.riskAcknowledged}) AS id`;
    return { id: r.id, idempotencyKey: key };
  });
}
export async function listMarketplace(actor: Actor, orgId: string) {
  assertCan(actor, "investments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const listings = await tx.investmentOpportunity.findMany({ orderBy: { createdAt: "desc" }, take: 100 }); // RLS: own + published
    const progress = new Map<string, { committedPaise: bigint; commitments: bigint; interests: bigint }>();
    for (const l of listings.filter((x) => x.publishedAt)) {
      const [p] = await tx.$queryRaw<{ committedPaise: bigint; commitments: bigint; interests: bigint }[]>`SELECT * FROM sim_listing_progress(${l.id}::uuid)`;
      if (p) progress.set(l.id, p);
    }
    const mine = await tx.investment.findMany({ where: { investorUserId: actor.userId }, orderBy: { createdAt: "desc" }, take: 100 });
    const ledger = can(actor, "investments:manage", { orgId }) ? await tx.simulatedLedgerEntry.findMany({ where: { orgId, investmentId: { not: null } }, orderBy: { createdAt: "desc" }, take: 100 }) : [];
    return { listings: listings.map((l) => ({ ...l, own: l.orgId === orgId, progress: progress.get(l.id) ?? null })), mine, ledger };
  });
}
