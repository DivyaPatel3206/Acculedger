import "server-only";
import { withTenant } from "@/server/db/tenant";
import { resolveActor } from "@/server/auth/actor";
import { systemCtx } from "@/server/auth/system";
import { can } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { acceptShared } from "@/server/sync/sync.service";
import { notifySafely } from "@/server/notifications/notify";
import { decideSharedAccept } from "./shared-accept";

/**
 * Daily (and on demand): accept pending shared invoices that pass the buyer's rule, with the permissions of the
 * person who switched the rule on. Returns how many were accepted. Each acceptance goes through acceptShared, so
 * the usual checks (snapshot hash, matching an existing purchase record) still apply.
 */
export async function autoAcceptSharedFor(orgId: string, now = new Date()): Promise<number> {
  const settings = await withTenant(systemCtx(orgId), (tx) => tx.automationSetting.findUnique({ where: { orgId }, select: { autoAcceptShared: true, autoAcceptMaxPaise: true, autoAcceptMinHistory: true, autoAcceptUserId: true } }));
  if (!settings?.autoAcceptShared || !settings.autoAcceptUserId) return 0;
  const actor = await resolveActor(settings.autoAcceptUserId, orgId);
  if (!actor?.membership || actor.membership.orgId !== orgId || !can(actor, "purchases:write", { orgId })) return 0;
  const ctx = ctxFor(actor, orgId);
  const pending = await withTenant(ctx, async (tx) => {
    const rows = await tx.sharedTransaction.findMany({ where: { buyerOrgId: orgId, status: "PENDING_BUYER" }, select: { id: true, sellerOrgId: true, snapshot: true, snapshotHash: true }, take: 100 });
    const since = new Date(now.getTime() - 180 * 86_400_000);
    const out: { id: string; hash: string; number: string; supplier: string | null; history: { accepted: number; disputedRecently: number; disputedOpen: number }; total: bigint }[] = [];
    for (const r of rows) {
      const [accepted, disputedRecently, disputedOpen] = await Promise.all([
        tx.sharedTransaction.count({ where: { buyerOrgId: orgId, sellerOrgId: r.sellerOrgId, status: "ACCEPTED" } }),
        tx.discrepancyCase.count({ where: { buyerOrgId: orgId, sellerOrgId: r.sellerOrgId, createdAt: { gte: since } } }),
        tx.sharedTransaction.count({ where: { buyerOrgId: orgId, sellerOrgId: r.sellerOrgId, status: "DISPUTED" } }),
      ]);
      const snap = r.snapshot as { invoiceNumber: string; totalPaise: number | string; supplier: { name: string | null } };
      out.push({ id: r.id, hash: r.snapshotHash, number: snap.invoiceNumber, supplier: snap.supplier?.name ?? null, history: { accepted, disputedRecently, disputedOpen }, total: BigInt(snap.totalPaise) });
    }
    return out;
  });
  let n = 0;
  for (const p of pending) {
    const d = decideSharedAccept({ enabled: true, maxTotalPaise: settings.autoAcceptMaxPaise, minHistory: settings.autoAcceptMinHistory }, p.history, p.total);
    if (!d.accept) continue;
    try {
      const r = await acceptShared(actor, p.id, p.hash, orgId);
      if (r.idempotent) continue;
      n++;
      await withTenant(ctx, async (tx) => {
        await recordAudit(tx, { orgId, actor, action: "shared.auto_accepted", entityType: "shared_transaction", entityId: p.id, after: { rule: { maxPaise: settings.autoAcceptMaxPaise.toString(), minHistory: settings.autoAcceptMinHistory }, history: p.history } });
        await notifySafely(tx, {
          orgId, userId: actor.userId, kind: "shared.auto_accepted", entityType: "shared_transaction", entityId: p.id, dedupKey: `shared:${p.id}:auto`,
          title: `Invoice ${p.number} from ${p.supplier ?? "a supplier"} was accepted automatically`,
          body: "It matched your auto-accept rule (trusted supplier, no recent disputes, within your limit). If something is wrong, raise it with the supplier or record a credit note.",
        });
      });
    } catch { /* a failed check leaves it pending for a person */ }
  }
  return n;
}
