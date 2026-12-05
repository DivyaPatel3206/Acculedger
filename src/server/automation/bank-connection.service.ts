import "server-only";
import { createHash } from "node:crypto";
import { withTenant, type TenantContext } from "@/server/db/tenant";
import { RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { SYSTEM, systemCtx } from "@/server/auth/system";
import { notifySafely } from "@/server/notifications/notify";
import { getEnv } from "@/lib/env";
import { accountAggregatorProvider, type AaProvider, type MockHints } from "./account-aggregator";
import { insertLines } from "./bank-statement.service";

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The Owner connects a bank account: AccuLedger asks the Account Aggregator for a consent; the Owner approves it in
 * the AA's screens (OTP, pick the account). Nothing is fetched until the consent is ACTIVE. Returns the AA's approval
 * page (null for the mock, which approves at once).
 */
export async function connectBank(actor: Actor, orgId: string, input: { mobile: string; accountLabel?: string | null }, provider: AaProvider | null = accountAggregatorProvider()) {
  assertCan(actor, "business_profile:write", { orgId });
  if (!provider) throw new RuleError("No Account Aggregator is set up on this server (ACCOUNT_AGGREGATOR_PROVIDER).", "22023");
  const mobile = input.mobile.replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(mobile)) throw new RuleError("Enter the 10-digit mobile number registered with your bank.", "22023");
  const now = new Date();
  const c = await provider.createConsent({ orgId, mobile, from: new Date(now.getTime() - 180 * DAY), to: new Date(now.getTime() + 365 * DAY), redirectUrl: `${getEnv().BETTER_AUTH_URL.replace(/\/$/, "")}/payments/bank-statement?connected=1` });
  const conn = await withTenant(ctxFor(actor, orgId), async (tx) => {
    const row = await tx.bankConnection.create({ data: { orgId, provider: provider.id, consentId: c.consentId, accountLabel: input.accountLabel?.slice(0, 80) || null, createdBy: actor.userId }, select: { id: true } });
    // The mobile number is used only for the consent request; it is not stored or logged.
    await recordAudit(tx, { orgId, actor, action: "bank.connection_requested", entityType: "bank_connection", entityId: row.id, after: { provider: provider.id, mock: provider.isMock } });
    return row;
  });
  if (!c.url) await syncConnection(ctxFor(actor, orgId), actor, orgId, conn.id, provider); // mock: approved at once
  return { connectionId: conn.id, approvalUrl: c.url };
}

/**
 * One step of the scheduled sync for a connection (also "Sync now"):
 *  PENDING consent → ask the AA whether it was approved;
 *  ACTIVE with a data session waiting → fetch it; when ready, store new transactions and run the passbook check;
 *  ACTIVE with nothing waiting → ask for the days since the last sync (2 days of overlap; duplicates are skipped by
 *  the bank's transaction id).
 * Never throws: problems are written to lastError and shown on the page.
 */
export async function syncConnection(ctx: TenantContext, actor: Actor | typeof SYSTEM, orgId: string, connectionId: string, provider: AaProvider | null = accountAggregatorProvider(), now = new Date()) {
  const conn = await withTenant(ctx, (tx) => tx.bankConnection.findFirst({ where: { id: connectionId, orgId } }));
  if (!conn || !provider || conn.provider !== provider.id || ["REVOKED", "EXPIRED", "REJECTED"].includes(conn.status)) return { status: conn?.status ?? "MISSING", imported: 0, reconciled: 0 };
  const save = (data: Record<string, unknown>) => withTenant(ctx, (tx) => tx.bankConnection.update({ where: { id: conn.id }, data: { ...data, updatedAt: new Date() } }));
  try {
    let status = conn.status;
    if (status === "PENDING" || status === "PAUSED") {
      const st = await provider.consentStatus(conn.consentId);
      status = st.status;
      await save({ status, maskedAccount: st.maskedAccount ?? conn.maskedAccount, fipId: st.fipId ?? conn.fipId, lastError: null });
      if (status !== "ACTIVE") return { status, imported: 0, reconciled: 0 };
    }
    let sessionId = conn.pendingSessionId;
    const from = conn.syncedThrough ? new Date(conn.syncedThrough.getTime() - 2 * DAY) : new Date(now.getTime() - 90 * DAY);
    if (!sessionId) {
      sessionId = (await provider.createSession(conn.consentId, from, now)).sessionId;
      await save({ pendingSessionId: sessionId });
    }
    const hints = provider.isMock ? await mockHints(ctx, orgId, now) : undefined;
    const data = await provider.fetchSession(sessionId, hints);
    if (data.status === "PENDING") return { status: "WAITING_FOR_BANK", imported: 0, reconciled: 0 };
    if (data.status === "FAILED" || data.status === "EXPIRED") {
      await save({ pendingSessionId: null, lastError: `The bank did not send data (${data.status}). It will be asked again on the next sync.` });
      return { status: data.status, imported: 0, reconciled: 0 };
    }
    const lines = data.accounts.flatMap((a) => a.lines);
    const sha256 = createHash("sha256").update(`${conn.id}:${sessionId}:${lines.map((l) => l.externalId).join(",")}`).digest("hex");
    const r = await withTenant(ctx, (tx) => insertLines(tx, actor, orgId, {
      fileName: `${provider.isMock ? "MOCK bank feed" : "Bank feed"} ${iso(from)} to ${iso(now)}`, sha256, accountLabel: conn.accountLabel ?? data.accounts[0]?.maskedAccount ?? null,
      source: provider.isMock ? "ACCOUNT_AGGREGATOR_MOCK" : "ACCOUNT_AGGREGATOR", connectionId: conn.id, lines: lines.map((l) => ({ ...l })),
    }));
    // PARTIAL: some accounts answered. Keep what came and ask again next time from the same start date.
    await save(data.status === "COMPLETED" ? { pendingSessionId: null, syncedThrough: now, lastSyncAt: now, lastError: null, maskedAccount: data.accounts[0]?.maskedAccount ?? conn.maskedAccount } : { pendingSessionId: null, lastSyncAt: now, lastError: "Some accounts had not answered; the rest will come on the next sync." });
    if (r.lines > 0) {
      const open = r.lines - r.reconciled;
      await withTenant(ctx, (tx) => notifySafely(tx, {
        orgId, roles: ["OWNER", "ACCOUNTANT"], kind: "bank.synced", entityType: "bank_connection", entityId: conn.id, dedupKey: `bank:${conn.id}:${sha256.slice(0, 16)}`,
        title: `${r.lines} new bank entr${r.lines === 1 ? "y" : "ies"}: ${r.reconciled} matched your books automatically`,
        body: open ? `${open} entr${open === 1 ? "y needs" : "ies need"} a look on Payments → Bank statement (${r.suggested} with a suggested invoice).` : "Everything the bank showed is already in your books.",
      }));
    }
    return { status: data.status, imported: r.lines, reconciled: r.reconciled };
  } catch (e) {
    await save({ lastError: `Sync failed (${(e as Error).message.slice(0, 60)}). It will be tried again.` }).catch(() => undefined);
    return { status: "ERROR", imported: 0, reconciled: 0 };
  }
}

/** For the mock only: what is in the books (to mirror) and a couple of unpaid invoices (to show suggestions). */
async function mockHints(ctx: TenantContext, orgId: string, now: Date): Promise<MockHints> {
  return withTenant(ctx, async (tx) => {
    const since = new Date(now.getTime() - 60 * DAY);
    const pays = await tx.payment.findMany({ where: { orgId, status: { in: ["CAPTURED", "MANUALLY_RECORDED"] }, method: { not: "CASH" }, receivedAt: { gte: since } }, select: { id: true, direction: true, amountPaise: true, receivedAt: true, settledAt: true, reference: true }, take: 20, orderBy: { receivedAt: "desc" } });
    const inv = await tx.invoice.findMany({ where: { orgId, status: { in: ["ISSUED", "PARTIALLY_PAID"] } }, select: { id: true, kind: true, number: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true }, take: 2, orderBy: { issueDate: "asc" } });
    return {
      today: iso(now),
      recorded: pays.map((p) => ({ id: p.id, direction: p.direction === "OUT" ? "OUT" : "IN", amountPaise: Number(p.amountPaise), date: iso(new Date((p.settledAt ?? p.receivedAt)!.getTime() + DAY)), reference: p.reference })),
      unpaid: inv.map((i) => ({ id: i.id, kind: i.kind as "SALES" | "PURCHASE", number: i.number, party: i.kind === "SALES" ? i.buyerName : i.sellerName, openPaise: Number(i.totalPaise - i.paidPaise - i.creditedPaise) })).filter((i) => i.openPaise > 0),
    };
  });
}

export async function listConnections(actor: Actor, orgId: string) {
  assertCan(actor, "payments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) => tx.bankConnection.findMany({
    where: { orgId, status: { notIn: ["REVOKED"] } }, orderBy: { createdAt: "desc" },
    select: { id: true, provider: true, status: true, maskedAccount: true, accountLabel: true, lastSyncAt: true, syncedThrough: true, lastError: true, pendingSessionId: true },
  }));
}

export async function syncNow(actor: Actor, orgId: string, connectionId: string) {
  assertCan(actor, "payments:write", { orgId });
  return syncConnection(ctxFor(actor, orgId), actor, orgId, connectionId);
}

/** Stops syncing here. The consent itself is revoked in the Account Aggregator's app (AccuLedger says so). */
export async function disconnectBank(actor: Actor, orgId: string, connectionId: string) {
  assertCan(actor, "business_profile:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.bankConnection.updateMany({ where: { id: connectionId, orgId, status: { not: "REVOKED" } }, data: { status: "REVOKED", pendingSessionId: null, updatedAt: new Date() } });
    if (r.count) await recordAudit(tx, { orgId, actor, action: "bank.disconnected", entityType: "bank_connection", entityId: connectionId });
  });
}

/** Daily job: every live connection of a business (system user, inside that business). */
export async function syncAllConnections(orgId: string, now = new Date()) {
  const conns = await withTenant(systemCtx(orgId), (tx) => tx.bankConnection.findMany({ where: { orgId, status: { in: ["PENDING", "ACTIVE", "PAUSED"] } }, select: { id: true } }));
  let imported = 0, reconciled = 0;
  for (const c of conns) {
    const r = await syncConnection(systemCtx(orgId), SYSTEM, orgId, c.id, accountAggregatorProvider(), now);
    imported += r.imported; reconciled += r.reconciled;
  }
  return { connections: conns.length, imported, reconciled };
}
