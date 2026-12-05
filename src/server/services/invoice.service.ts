import "server-only";
import { withTenant } from "@/server/db/tenant";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { recordAudit } from "./audit.service";
import { ctxFor } from "./business-profile.service";

const kindResource = { SALES: "sales", PURCHASE: "purchases" } as const;

/** Minimal read path used to prove authorization + isolation. Full invoice flows come later. */
export async function listInvoices(
  actor: Actor,
  orgId: string,
  kind: "SALES" | "PURCHASE" = "SALES",
) {
  assertCan(actor, `${kindResource[kind]}:read`, { orgId });
  const e = actor.persona === "AUDITOR" ? actor.engagement : undefined;
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const rows = await tx.invoice.findMany({
      where: { orgId, kind, ...(e ? { issueDate: { gte: e.periodStart, lte: e.periodEnd } } : {}) },
      select: { id: true, number: true, status: true, issueDate: true, totalPaise: true },
      orderBy: { issueDate: "desc" },
    });
    if (e)
      await recordAudit(tx, {
        orgId,
        actor,
        action: "audit.invoices_viewed",
        entityType: "invoice",
        after: { count: rows.length },
      });
    return rows;
  });
}

/** Customer persona: only invoices where they are the named customer, across sellers. */
export async function listMyInvoices(actor: Actor) {
  assertCan(actor, "own_invoices:read", { ownerUserId: actor.userId });
  return withTenant({ userId: actor.userId, mode: "none" }, (tx) =>
    tx.invoice.findMany({
      where: { customerUserId: actor.userId },
      select: { id: true, number: true, status: true, totalPaise: true },
    }),
  );
}

export async function updateInvoiceNotes(
  actor: Actor,
  orgId: string,
  invoiceId: string,
  notes: string,
) {
  assertCan(actor, "sales:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const before = await tx.invoice.findFirst({
      where: { id: invoiceId, orgId },
      select: { id: true, notes: true, version: true, status: true },
    });
    if (!before) return null; // same answer whether it does not exist or belongs to another org
    if (before.status !== "DRAFT") throw new Error("Only draft invoices can be edited");
    const after = await tx.invoice.update({
      where: { id: invoiceId },
      data: { notes: notes.slice(0, 2000), version: { increment: 1 } },
      select: { id: true, version: true },
    });
    await recordAudit(tx, {
      orgId,
      actor,
      action: "invoice.updated",
      entityType: "invoice",
      entityId: invoiceId,
      before: { version: before.version },
      after: { version: after.version, notesChanged: true },
    });
    return after;
  });
}

/** Product list; cost price is returned only to actors who can read purchases. */
export async function listProducts(actor: Actor, orgId: string) {
  assertCan(actor, "products:read", { orgId });
  const showCost = can(actor, "purchases:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const ps = await tx.product.findMany({ where: { orgId }, orderBy: { sku: "asc" } });
    return ps.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      salePricePaise: p.salePricePaise,
      gstRateBp: p.gstRateBp,
      ...(showCost ? { purchasePricePaise: p.purchasePricePaise } : {}),
    }));
  });
}
