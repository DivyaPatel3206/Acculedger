import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { withTenant } from "@/server/db/tenant";
import { ctxFor } from "@/server/services/business-profile.service";
import { latestChecks } from "@/server/gstin/gstin.service";
import { partyBalances, partyHistory } from "@/server/services/parties.service";
import { latePaymentRisk } from "@/server/analytics/analytics.service";
import { CustomerReminderForm, GstinCheckButton } from "@/components/forms/payment-forms";
import { BillChip, PartyChip } from "@/components/entity/chips";
import { Card, CardHeader } from "@/components/ui/card";
import { FilterRow, Layer, Needs, PageHeader, type Need } from "@/components/page-layout";
import { inrWhole } from "@/lib/format";

/**
 * Parties (design spec): who owes you most, whom you owe most → GSTINs that failed a check, customers often late →
 * every party as a chip. Opening a party (?gstin= or ?q=) shows its full history and payment habit.
 */
type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

export default async function PartiesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "parties:read", { orgId })) return <PageHeader title="Parties" sub="Your role does not include parties." />;
  const sp = await searchParams;
  const focus = { gstin: one(sp.gstin)?.toUpperCase() ?? null, name: one(sp.q) };
  const tab = one(sp.show) === "suppliers" ? "suppliers" : one(sp.show) === "customers" ? "customers" : "all";
  const { customers, suppliers, own } = await withTenant(ctxFor(s.actor, orgId), async (tx) => ({
    own: await tx.businessProfile.findUnique({ where: { orgId }, select: { gstin: true, legalName: true } }),
    customers: await tx.customer.findMany({ where: { orgId }, orderBy: { name: "asc" }, take: 200, select: { id: true, name: true, gstin: true, linkedOrgId: true, linkedUserId: true, reminderEmail: true, remindersOptOut: true, whatsappOptInAt: true } }),
    suppliers: await tx.supplier.findMany({ where: { orgId }, orderBy: { name: "asc" }, take: 200, select: { id: true, name: true, gstin: true } }),
  }));
  const gstins = [own?.gstin, ...customers.map((c) => c.gstin), ...suppliers.map((x) => x.gstin)].filter((g): g is string => !!g);
  const [checks, bal, risk, hist] = await Promise.all([
    latestChecks(s.actor, orgId, gstins), partyBalances(s.actor, orgId),
    can(s.actor, "receivables:read", { orgId }) ? latePaymentRisk(s.actor, orgId) : Promise.resolve(null),
    focus.gstin || focus.name ? partyHistory(s.actor, orgId, focus) : Promise.resolve(null),
  ]);
  const write = can(s.actor, "parties:write", { orgId });
  const tag = (g: string | null) => (g ? checks[g]?.label ?? "Never checked" : "No GSTIN");
  const verified = (g: string | null) => !!g && checks[g]?.outcome === "PROVIDER_VERIFIED" && !checks[g]?.isMock;
  const failed = [...customers, ...suppliers].filter((p) => p.gstin && checks[p.gstin] && checks[p.gstin].outcome === "FAILED");
  const lateBy = new Map<string, number>();
  for (const r of risk?.rows ?? []) if (r.band === "HIGH" && r.party) lateBy.set(r.party, (lateBy.get(r.party) ?? 0) + 1);
  const n = (k: number, o: string, m = `${o}s`) => `${k} ${k === 1 ? o : m}`;

  const needs: Need[] = [];
  if (failed.length) needs.push({ tone: "danger", title: `${n(failed.length, "GSTIN")} failed a check`, line: `${failed.slice(0, 2).map((p) => p.name).join(", ")}${failed.length > 2 ? " and others" : ""}. Bills to them may not count for GST.`, href: `/parties?gstin=${encodeURIComponent(failed[0].gstin!)}`, action: "See party" });
  if (lateBy.size) needs.push({ tone: "warn", title: `${n(lateBy.size, "customer")} likely to pay late`, line: [...lateBy.keys()].slice(0, 3).join(", "), href: "/insights#late-payment", action: "See why" });

  return (
    <div className="space-y-8">
      <PageHeader kicker="Directory / Parties" title="Parties" sub="Customers and suppliers, what they owe and how they pay." />

      {hist && (
        <Card aria-labelledby="party-h" className="border-[var(--brand)]">
          <CardHeader id="party-h" title={hist.label ?? "Party"} sub={`${hist.gstin ?? "No GSTIN"}${hist.gstin ? ` · ${tag(hist.gstin)}` : ""}`} action={<Link href="/parties" className="inline-flex min-h-11 items-center text-[0.8125rem] font-medium text-[var(--brand)] sm:min-h-9">Close</Link>} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {hist.theyPay && <p className="rounded-lg bg-[var(--surface-1)] p-3 text-[0.875rem]"><span className="block text-[0.8125rem] text-[var(--muted)]">How they pay you</span>{hist.theyPay.sentence}</p>}
            {hist.youPay && <p className="rounded-lg bg-[var(--surface-1)] p-3 text-[0.875rem]"><span className="block text-[0.8125rem] text-[var(--muted)]">How you pay them</span>{hist.youPay.sentence}</p>}
          </div>
          <h3 className="mb-2 mt-4 font-semibold">Bills ({hist.bills.length}{hist.bills.length === 20 ? ", latest" : ""})</h3>
          {hist.bills.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No bills with this party that you can see.</p> : (
            <ul className="grid grid-cols-1 gap-2 xl:grid-cols-2">{hist.bills.map((b) => {
              const open = b.totalPaise - b.paidPaise - b.creditedPaise;
              return <li key={b.id}><BillChip id={b.id} kind={b.kind} number={b.number} party={b.kind === "SALES" ? "You sold" : "You bought"} amountPaise={b.totalPaise} status={b.status} dueDate={open > 0n ? b.dueDate : null} overdue={open > 0n && !!b.dueDate && b.dueDate < new Date() && ["ISSUED", "PARTIALLY_PAID"].includes(b.status)} /></li>;
            })}</ul>
          )}
        </Card>
      )}

      <Layer id="Where you stand">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {bal.owedToYou && (
            <Card>
              <CardHeader title="Who owes you most" />
              {bal.owedToYou.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No one owes you anything right now.</p> : (
                <ul className="space-y-2">{bal.owedToYou.map((p) => <li key={`${p.name}${p.gstin}`}><PartyChip name={p.name} gstin={p.gstin} verified={verified(p.gstin)} balancePaise={p.openPaise} balanceLabel={`${p.bills} open bill${p.bills === 1 ? "" : "s"}`} /></li>)}</ul>
              )}
            </Card>
          )}
          {bal.youOwe && (
            <Card>
              <CardHeader title="Whom you owe most" />
              {bal.youOwe.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">You don&apos;t owe anyone right now.</p> : (
                <ul className="space-y-2">{bal.youOwe.map((p) => <li key={`${p.name}${p.gstin}`}><PartyChip name={p.name} gstin={p.gstin} verified={verified(p.gstin)} balancePaise={p.openPaise} balanceLabel={`${p.bills} open bill${p.bills === 1 ? "" : "s"}`} /></li>)}</ul>
              )}
            </Card>
          )}
        </div>
        {bal.owedToYou && bal.owedToYou.length > 0 && <p className="text-[0.8125rem] text-[var(--muted)]">Top {bal.owedToYou.length} hold {inrWhole(bal.owedToYou.reduce((a, p) => a + p.openPaise, 0n))} of what you are owed.</p>}
      </Layer>

      <Layer id="needs-h" title="What needs you">
        <Needs needs={needs} clearLine="No GSTIN failed a check, and no customer looks likely to pay late." />
      </Layer>

      <Layer id="all-h" title="All parties" sub="A GSTIN check is stored with who checked, when and the result. A format check or a test result is never an official verification.">
        <FilterRow label="Show parties" options={[
          { label: "All", href: "/parties?show=all#all-h", count: customers.length + suppliers.length, active: tab === "all" },
          { label: "Customers", href: "/parties?show=customers#all-h", count: customers.length, active: tab === "customers" },
          { label: "Suppliers", href: "/parties?show=suppliers#all-h", count: suppliers.length, active: tab === "suppliers" },
        ]} />
        {own?.gstin && (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-4 text-[0.875rem]">
            <p><span className="font-semibold">Your business:</span> {own.legalName} · {own.gstin}</p>
            <p className="text-[0.8125rem] text-[var(--muted)]">{tag(own.gstin)}</p>
            {can(s.actor, "business_profile:write", { orgId }) && <div className="mt-2"><GstinCheckButton gstin={own.gstin} subject="OWN_PROFILE" /></div>}
          </div>
        )}
        {tab !== "suppliers" && (
          <section aria-labelledby="cust-h" className="space-y-2">
            <h3 id="cust-h" className="font-semibold">Customers</h3>
            {customers.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No customers yet.</p> : (
              <ul className="grid grid-cols-1 gap-3 xl:grid-cols-2">{customers.map((c) => (
                <li key={c.id} className="space-y-1.5">
                  <PartyChip name={c.name} gstin={c.gstin} verified={verified(c.gstin)} balancePaise={null} />
                  <p className="px-1 text-[0.75rem] text-[var(--muted)]">{tag(c.gstin)}{c.linkedOrgId ? " · on AccuLedger" : c.linkedUserId ? " · has an AccuLedger account" : ""}</p>
                  {write && (c.gstin || (!c.linkedOrgId && !c.linkedUserId)) && (
                    <details className="px-1">
                      <summary className="inline-flex min-h-11 cursor-pointer items-center text-[0.8125rem] font-medium text-[var(--brand)] sm:min-h-8">Check GSTIN and reminders</summary>
                      <div className="space-y-2 pt-1">
                        {c.gstin && <GstinCheckButton gstin={c.gstin} subject="CUSTOMER" />}
                        {!c.linkedOrgId && !c.linkedUserId && <CustomerReminderForm customerId={c.id} email={c.reminderEmail} optOut={c.remindersOptOut} whatsappOptIn={!!c.whatsappOptInAt} />}
                      </div>
                    </details>
                  )}
                </li>
              ))}</ul>
            )}
          </section>
        )}
        {tab !== "customers" && (
          <section aria-labelledby="sup-h" className="space-y-2">
            <h3 id="sup-h" className="font-semibold">Suppliers</h3>
            {suppliers.length === 0 ? <p className="text-[0.875rem] text-[var(--muted)]">No suppliers yet.</p> : (
              <ul className="grid grid-cols-1 gap-3 xl:grid-cols-2">{suppliers.map((x) => (
                <li key={x.id} className="space-y-1.5">
                  <PartyChip name={x.name} gstin={x.gstin} verified={verified(x.gstin)} balancePaise={null} />
                  <p className="px-1 text-[0.75rem] text-[var(--muted)]">{tag(x.gstin)}</p>
                  {write && x.gstin && <div className="px-1"><GstinCheckButton gstin={x.gstin} subject="SUPPLIER" /></div>}
                </li>
              ))}</ul>
            )}
          </section>
        )}
      </Layer>
    </div>
  );
}
