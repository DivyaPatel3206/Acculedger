import "server-only";
import { withTenant, type TenantContext } from "@/server/db/tenant";
import { SYSTEM } from "@/server/auth/system";
import { notifySafely } from "@/server/notifications/notify";
import { RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { expiryFor, isFresh, label, localCheck, namesMatch, outcomeFor, type Outcome } from "./policy";
import { getGstinProvider, GstinProviderError, type GstinProvider } from "./providers";

/**
 * GSTIN checks. Every check is stored (append-only) with provider, mock flag, outcome, reference, check time and
 * expiry. Cached results are reused until they expire; ERROR results are never cached. Max 30 provider calls per
 * organization per hour. Only the business's OWN profile is updated from a result (never a counterparty's).
 */
export type Subject = "OWN_PROFILE" | "CUSTOMER" | "SUPPLIER" | "ADHOC";
const HOURLY_LIMIT = 30;

export async function checkGstin(actor: Actor, orgId: string, gstinInput: string, opts: { subject: Subject; force?: boolean } = { subject: "ADHOC" }, provider: GstinProvider | null = safeProvider(), now = new Date()) {
  assertCan(actor, opts.subject === "OWN_PROFILE" ? "business_profile:write" : "parties:write", { orgId });
  return checkGstinIn(ctxFor(actor, orgId), actor, orgId, gstinInput, opts, provider, now);
}

/**
 * The check itself, in a given tenant context. checkGstin() calls it after its permission check; the daily job calls
 * it with the system context to re-check saved customers and suppliers (Day 9).
 */
export async function checkGstinIn(ctx: TenantContext, actor: Actor | typeof SYSTEM, orgId: string, gstinInput: string, opts: { subject: Subject; force?: boolean }, provider: GstinProvider | null, now = new Date()) {
  const l = localCheck(gstinInput);
  return withTenant(ctx, async (tx) => {
    const own = await tx.businessProfile.findUnique({ where: { orgId }, select: { gstin: true, legalName: true } });
    if (opts.subject === "OWN_PROFILE" && own?.gstin !== l.normalized) throw new RuleError("This is not your business's GSTIN.", "22023");
    const base = { orgId, gstin: l.normalized, requestedBy: actor.userId, subjectType: opts.subject, formatValid: l.formatValid, checksumValid: l.checksumValid, checkedAt: now };
    // 1. Local checks only: invalid format/checksum never reaches a provider; no provider -> format/checksum only.
    if (!l.formatValid || !l.checksumValid || !provider) {
      const outcome: Outcome = l.formatValid && l.checksumValid ? "NOT_VERIFIED" : "FAILED";
      const row = await tx.gstinVerification.create({ data: { ...base, provider: "local-format", isMock: false, outcome, errorCode: l.problems.join(",") || null, summary: { problems: l.problems } } });
      return present(row, now, false);
    }
    // 2. Cache.
    if (!opts.force) {
      const cached = await tx.gstinVerification.findFirst({ where: { orgId, gstin: l.normalized, provider: provider.id, expiresAt: { gt: now } }, orderBy: { checkedAt: "desc" } });
      if (cached && isFresh(cached, now)) return present(cached, now, true);
    }
    const recent = await tx.gstinVerification.count({ where: { orgId, provider: provider.id, checkedAt: { gt: new Date(now.getTime() - 3_600_000) } } });
    if (recent >= HOURLY_LIMIT) throw new RuleError("Too many GSTIN checks this hour. Try again later.", "23514");
    return { pending: true as const, base, normalized: l.normalized, ownName: opts.subject === "OWN_PROFILE" ? own?.legalName ?? null : null };
  }).then(async (r) => {
    if (!("pending" in r)) return r;
    // 3. Provider call outside the transaction (timeouts must not hold locks).
    let res: Awaited<ReturnType<GstinProvider["verify"]>> | undefined, err: string | null = null;
    try { res = await provider!.verify(r.normalized); } catch (e) { err = e instanceof GstinProviderError ? e.code : "ERROR"; }
    return withTenant(ctx, async (tx) => {
      const status = res?.status ?? "ERROR";
      const outcome = outcomeFor(status, provider!.isMock, r.ownName ? namesMatch(res?.legalName, r.ownName) : null);
      const row = await tx.gstinVerification.create({
        data: {
          ...r.base, provider: provider!.id, isMock: provider!.isMock, outcome: outcome === "PROVIDER_VERIFIED" && !res?.reference ? "NOT_VERIFIED" : outcome,
          providerReference: res?.reference ?? null, registrationStatus: res?.status ?? null, legalName: res?.legalName ?? null, errorCode: err,
          expiresAt: expiryFor(status, provider!.isMock, now), summary: res ? { tradeName: res.tradeName, stateCode: res.stateCode } : { error: err },
        },
      });
      if (opts.subject === "OWN_PROFILE" && !err) {
        const state = row.outcome === "PROVIDER_VERIFIED" ? "PROVIDER_VERIFIED" : row.outcome === "MOCK_CHECKED" ? "MOCK_CHECKED" : row.outcome === "FAILED" ? "FAILED" : "NOT_VERIFIED";
        await tx.businessProfile.update({ where: { orgId }, data: { verificationState: state, verificationProvider: provider!.id, verificationIsMock: provider!.isMock, verifiedAt: state === "PROVIDER_VERIFIED" ? now : null } });
      }
      await recordAudit(tx, { orgId, actor: actor as Actor, action: "gstin.checked", entityType: "gstin_verification", entityId: row.id, after: { provider: provider!.id, isMock: provider!.isMock, outcome: row.outcome } }); // GSTIN itself not logged
      // Day 9: a saved customer's or supplier's GSTIN is no longer active → tell the owners and accountants once per status.
      if ((opts.subject === "CUSTOMER" || opts.subject === "SUPPLIER") && res && BAD_STATUS.includes(res.status)) {
        const who = opts.subject === "CUSTOMER" ? "customer" : "supplier";
        await notifySafely(tx, {
          orgId, kind: "gstin.inactive", entityType: "gstin_verification", entityId: row.id, dedupKey: `gstin:${l.normalized}:${res.status}`,
          title: `A ${who}'s GSTIN is ${res.status === "NOT_FOUND" ? "not found" : res.status.toLowerCase()}`,
          body: `${res.legalName ?? l.normalized} (${l.normalized}) shows as ${res.status.toLowerCase().replace("_", " ")} with ${provider!.isMock ? "the test provider" : provider!.id}. Check before issuing or accepting new invoices: tax credit may not be available on invoices from an inactive registration.`,
        });
      }
      return present(row, now, false);
    });
  });
}
const BAD_STATUS = ["CANCELLED", "SUSPENDED", "INACTIVE", "NOT_FOUND"];
export function safeProvider() { try { return getGstinProvider(); } catch { return null; } }
type Row = { id: string; gstin: string; provider: string; isMock: boolean; outcome: Outcome; registrationStatus: string | null; legalName: string | null; providerReference: string | null; checkedAt: Date; expiresAt: Date | null; errorCode: string | null };
const present = (r: Row, now: Date, cached: boolean) => ({ ...r, cached, fresh: isFresh(r, now), label: label(r, now) });

/** Latest stored check per GSTIN (for directory screens). */
export async function latestChecks(actor: Actor, orgId: string, gstins: string[], now = new Date()) {
  assertCan(actor, "parties:read", { orgId });
  if (gstins.length === 0) return {};
  const rows = await withTenant(ctxFor(actor, orgId), (tx) => tx.gstinVerification.findMany({ where: { orgId, gstin: { in: gstins } }, orderBy: { checkedAt: "desc" } }));
  const out: Record<string, ReturnType<typeof present>> = {};
  for (const r of rows) if (!out[r.gstin]) out[r.gstin] = present(r, now, false);
  return out;
}
