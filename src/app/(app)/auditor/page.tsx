import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { listAlerts } from "@/server/audit/audit.service";
import { AlertFilters, AlertTable, CountCards } from "@/components/audit/alert-table";
import { shortDate } from "@/lib/format";

/** Auditor-only dashboard. Scope (org, period, resources) comes from the ACTIVE engagement and is enforced server-side. */
export default async function AuditorPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const s = await getCurrentActor();
  if (!s || s.actor.persona !== "AUDITOR") return <p>This dashboard is for auditors with an active engagement. Business members use <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/audit-intelligence">Audit intelligence</Link>.</p>;
  const e = s.actor.engagement;
  if (!e || e.status !== "ACTIVE") return <p>You have no active audit engagement. Ask the business owner to grant one.</p>;
  const orgId = e.orgId;
  if (!can(s.actor, "risk:read", { orgId })) return <p>Your engagement does not include the <code>risk</code> scope, so alerts are not visible. Scopes granted: {e.scopes.join(", ")}.</p>;
  const f = await searchParams;
  const filters = { severity: f.severity, status: f.status, ruleId: f.ruleId, detection: f.detection, from: f.from, to: f.to };
  const { rows, counts, rules } = await listAlerts(s.actor, orgId, filters);
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][]).toString();
  return (
    <div className="max-w-6xl space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Auditor dashboard</h1>
        <div className="flex gap-3 text-sm"><Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/audit-intelligence/graph">Transaction graph</Link><Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/passport">Passports</Link><a className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={`/api/audit/report${qs ? `?${qs}` : ""}`}>Export audit report (CSV)</a></div>
      </div>
      <p className="rounded border border-[var(--line)] bg-[var(--card)] p-3 text-sm">Engagement scope: period {shortDate(e.periodStart)} – {shortDate(e.periodEnd)} · resources: {e.scopes.join(", ")}. You can read records in scope and record investigation work (comments, status, resolution){can(s.actor, "risk:write", { orgId }) ? "" : " — not available: no risk scope"}. You cannot change financial records.</p>
      <CountCards counts={counts} />
      <AlertFilters rules={rules} current={filters} action="/auditor" />
      <AlertTable rows={rows} />
    </div>
  );
}
