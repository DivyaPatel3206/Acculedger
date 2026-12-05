import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { can } from "@/server/security/permissions";
import { loadGraph } from "@/server/audit/graph.service";
import { GraphView } from "@/components/audit/graph-view";

const ser = <T,>(v: T): T => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

export default async function GraphPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; flagged?: string }> }) {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  if (!s || !orgId || !can(s.actor, "risk:read", { orgId })) return <p className="text-[var(--ink-2)]">Your role does not include the transaction graph.</p>;
  const sp = await searchParams;
  const iso = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const g = await loadGraph(s.actor, orgId, { from: iso(sp.from), to: iso(sp.to), flaggedOnly: sp.flagged === "1" });
  return (
    <div className="max-w-6xl space-y-4">
      <p className="text-sm"><Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={s.actor.persona === "AUDITOR" ? "/auditor" : "/audit-intelligence"}>← Alerts</Link></p>
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Transaction graph</h1>
      <p className="text-sm text-[var(--muted)]">Your organization at the centre and its direct counterparties only — other businesses&apos; own customers and suppliers are never shown. Edges are issued invoices (seller → buyer); “confirmed” means the buyer accepted the shared transaction on AccuLedger. Bounded to 1,500 invoices and 40 counterparties.</p>
      <form method="get" className="flex flex-wrap items-end gap-2 text-sm">
        <label className="text-xs">From<br /><input type="date" name="from" defaultValue={g.range.from} className="rounded border border-[var(--line)] px-2 py-1" /></label>
        <label className="text-xs">To<br /><input type="date" name="to" defaultValue={g.range.to} className="rounded border border-[var(--line)] px-2 py-1" /></label>
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="flagged" value="1" defaultChecked={sp.flagged === "1"} /> Only flagged</label>
        <button className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[var(--accent-ink)]" type="submit">Apply</button>
      </form>
      {g.kinds.length === 0 && <p className="text-sm text-[var(--warn-ink)]">Your access does not include sales or purchases, so no relationships can be shown.</p>}
      {(g.truncatedTxns || g.truncatedNodes > 0) && <p className="text-sm text-[var(--warn-ink)]">Limited view: {g.truncatedTxns ? "only the latest 1,500 invoices are included" : ""}{g.truncatedNodes ? `${g.truncatedTxns ? "; " : ""}${g.truncatedNodes} smaller counterparties are hidden` : ""}. Narrow the date range.</p>}
      {g.edges.length === 0 ? <p className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm text-[var(--muted)]">No transactions in this range.</p> : <GraphView nodes={ser(g.nodes)} edges={ser(g.edges) as never} selfId={orgId} />}
    </div>
  );
}
