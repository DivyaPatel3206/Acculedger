import "server-only";
import { randomBytes } from "node:crypto";
import { withTenant } from "@/server/db/tenant";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { RuleError } from "@/server/db/pg-errors";
import { getEnv } from "@/lib/env";
import { billSnapshot, canonical, sha256, TOKEN_RE, type BillSnapshot } from "@/lib/bill-snapshot";

/**
 * Bill links (Phase 3): a seller sends a buyer a link to the bill; the buyer needs no account. The token is shown once,
 * at creation; only its hash is kept. The buyer can say "This is right" or "Something's wrong": neither changes the
 * bill, a payment or the books.
 */
export async function createBillLink(actor: Actor, orgId: string, invoiceId: string, now = new Date()) {
  assertCan(actor, "sales:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const inv = await tx.invoice.findFirst({ where: { id: invoiceId, orgId }, include: { items: { orderBy: { lineNo: "asc" } } } });
    if (!inv || inv.kind !== "SALES") throw new RuleError("Only a bill you sent can be shared with a link.", "23514");
    if (["DRAFT", "CANCELLED", "VOID"].includes(inv.status)) throw new RuleError("Confirm the bill before sharing it.", "23514");
    const profile = await tx.businessProfile.findUnique({ where: { orgId }, select: { legalName: true, tradeName: true, stateCode: true } });
    const snapshot = billSnapshot(inv, { legalName: profile?.legalName ?? null, tradeName: profile?.tradeName ?? null, stateCode: profile?.stateCode ?? null });
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + getEnv().BILL_LINK_DAYS * 86_400_000);
    const link = await tx.billLink.create({ data: { orgId, invoiceId, tokenHash: sha256(token), snapshot, snapshotHash: sha256(canonical(snapshot)), createdBy: actor.userId, expiresAt }, select: { id: true } });
    await recordAudit(tx, { orgId, actor, action: "bill_link.created", entityType: "invoice", entityId: invoiceId, after: { linkId: link.id, expiresAt: expiresAt.toISOString() } });
    return { id: link.id, token, expiresAt };
  });
}

export async function listBillLinks(actor: Actor, orgId: string, invoiceId: string) {
  assertCan(actor, "sales:read", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) => tx.billLink.findMany({
    where: { orgId, invoiceId }, orderBy: { createdAt: "desc" }, take: 10,
    select: { id: true, createdAt: true, expiresAt: true, revokedAt: true, firstViewedAt: true, viewCount: true, response: true, responseNote: true, respondedAt: true },
  }));
}

export async function revokeBillLink(actor: Actor, orgId: string, linkId: string) {
  assertCan(actor, "sales:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.billLink.updateMany({ where: { id: linkId, orgId, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: actor.userId } });
    if (r.count) await recordAudit(tx, { orgId, actor, action: "bill_link.revoked", entityType: "bill_link", entityId: linkId });
    return r.count === 1;
  });
}

// ── Public (no account). The token is checked for shape before it is hashed; one answer for unknown, revoked, expired.
export type PublicBill = { id: string; snapshot: BillSnapshot; snapshotHash: string; status: string; paid: boolean; cancelled: boolean; openPaise: number; response: "ACCEPTED" | "PROBLEM" | null; respondedAt: string | null; expiresAt: string };
const ANON = { userId: "", mode: "none" as const };

export async function viewBillLink(token: string, count = true): Promise<PublicBill | null> {
  if (!TOKEN_RE.test(token)) return null;
  return withTenant(ANON, async (tx) => {
    const [r] = await tx.$queryRaw<{ v: PublicBill | null }[]>`SELECT bill_link_view(${sha256(token)}, ${count}) AS v`;
    return r?.v ?? null;
  });
}
export async function respondBillLink(token: string, response: "ACCEPTED" | "PROBLEM", note: string | null) {
  if (!TOKEN_RE.test(token)) return { ok: false as const, reason: "not_found" };
  return withTenant(ANON, async (tx) => {
    const [r] = await tx.$queryRaw<{ v: { ok: boolean; reason?: string; response?: string } }[]>`SELECT bill_link_respond(${sha256(token)}, ${response}, ${note}) AS v`;
    return r.v;
  });
}
