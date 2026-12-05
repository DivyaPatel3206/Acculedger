import "server-only";
import { withTenant } from "@/server/db/tenant";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "./business-profile.service";
import { paymentHabit, type Habit } from "@/lib/party-habit";

/** Parties page (design spec): who owes you most and whom you owe most, from open bills. Read-only. */
export async function partyBalances(actor: Actor, orgId: string, top = 3) {
  assertCan(actor, "parties:read", { orgId });
  const recv = can(actor, "receivables:read", { orgId }), pay = can(actor, "payables:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    type G = { name: string | null; gstin: string | null; open: bigint; bills: bigint };
    const group = (kind: "SALES" | "PURCHASE") => tx.$queryRaw<G[]>`
      SELECT CASE WHEN ${kind} = 'SALES' THEN "buyerName" ELSE "sellerName" END AS name,
             NULLIF(CASE WHEN ${kind} = 'SALES' THEN "buyerGstin" ELSE "sellerGstin" END, '') AS gstin,
             sum("totalPaise" - "paidPaise" - "creditedPaise")::bigint AS open, count(*)::bigint AS bills
        FROM invoices
       WHERE "orgId" = ${orgId}::uuid AND kind::text = ${kind} AND status IN ('ISSUED', 'PARTIALLY_PAID')
       GROUP BY 1, 2 HAVING sum("totalPaise" - "paidPaise" - "creditedPaise") > 0
       ORDER BY open DESC LIMIT ${top}`;
    const map = (rows: G[]) => rows.map((r) => ({ name: r.name ?? "Unknown party", gstin: r.gstin, openPaise: r.open, bills: Number(r.bills) }));
    return { owedToYou: recv ? map(await group("SALES")) : null, youOwe: pay ? map(await group("PURCHASE")) : null };
  });
}

/** One party's history: their bills (both directions, as the person may see) and how they pay. */
export async function partyHistory(actor: Actor, orgId: string, key: { gstin?: string | null; name?: string | null }, take = 20) {
  assertCan(actor, "parties:read", { orgId });
  const gstin = key.gstin && /^[0-9A-Z]{15}$/.test(key.gstin) ? key.gstin : null;
  const name = !gstin && key.name ? key.name.slice(0, 120) : null;
  if (!gstin && !name) return null;
  const sales = can(actor, "sales:read", { orgId }), purchases = can(actor, "purchases:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [customer, supplier] = await Promise.all([
      tx.customer.findFirst({ where: { orgId, ...(gstin ? { gstin } : { name: { equals: name!, mode: "insensitive" } }) }, select: { id: true, name: true, gstin: true, email: true, phone: true, stateCode: true, linkedOrgId: true } }),
      tx.supplier.findFirst({ where: { orgId, ...(gstin ? { gstin } : { name: { equals: name!, mode: "insensitive" } }) }, select: { id: true, name: true, gstin: true, email: true, phone: true, stateCode: true, linkedOrgId: true } }),
    ]);
    const sel = { id: true, kind: true, number: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true, status: true, issueDate: true, dueDate: true } as const;
    const or = [
      ...(sales ? [gstin ? { kind: "SALES" as const, buyerGstin: gstin } : { kind: "SALES" as const, buyerName: { equals: name!, mode: "insensitive" as const } }] : []),
      ...(purchases ? [gstin ? { kind: "PURCHASE" as const, sellerGstin: gstin } : { kind: "PURCHASE" as const, sellerName: { equals: name!, mode: "insensitive" as const } }] : []),
    ];
    const bills = or.length ? await tx.invoice.findMany({ where: { orgId, OR: or }, orderBy: { issueDate: "desc" }, take, select: sel }) : [];
    // Habit: fully paid bills with a due date; the date of the last settled payment is the date it was paid.
    const paid = or.length ? await tx.invoice.findMany({
      where: { orgId, OR: or, status: "PAID", dueDate: { not: null } }, orderBy: { issueDate: "desc" }, take: 50,
      select: { kind: true, dueDate: true, payments: { where: { status: { in: ["CAPTURED", "MANUALLY_RECORDED"] }, reversedAt: null }, select: { receivedAt: true, settledAt: true, createdAt: true } } },
    }) : [];
    const habitOf = (kind: "SALES" | "PURCHASE"): Habit => paymentHabit(paid.filter((p) => p.kind === kind && p.payments.length).map((p) => ({
      dueDate: p.dueDate!.toISOString().slice(0, 10),
      paidOn: p.payments.map((x) => (x.receivedAt ?? x.settledAt ?? x.createdAt).toISOString().slice(0, 10)).sort().at(-1)!,
    })), kind === "SALES" ? "they" : "you");
    const label = customer?.name ?? supplier?.name ?? bills[0]?.[bills[0]?.kind === "SALES" ? "buyerName" : "sellerName"] ?? name ?? gstin;
    return { label, gstin: gstin ?? customer?.gstin ?? supplier?.gstin ?? null, customer, supplier, bills, theyPay: sales ? habitOf("SALES") : null, youPay: purchases ? habitOf("PURCHASE") : null };
  });
}
