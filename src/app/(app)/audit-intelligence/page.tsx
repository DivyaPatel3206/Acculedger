import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { can } from "@/server/security/permissions";
import { listAlerts } from "@/server/audit/audit.service";
import { RULES } from "@/server/audit/rules";
import { withTenant } from "@/server/db/tenant";
import { ctxFor } from "@/server/services/business-profile.service";
import { AlertFilters, AlertTable, CountCards } from "@/components/audit/alert-table";
import { RuleSettingRow, ScanButton, SealBatchButton, VerifyChainButton } from "@/components/audit/audit-forms";
import { shortDate } from "@/lib/format";
import { SummaryCard } from "@/components/ui/card";
import { GoldenSplit, Layer, MoreDetails, Needs, Numbers, PageHeader, type Need } from "@/components/page-layout";

const sec = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6";

export default async function AuditIntelligencePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  if (!s || !orgId || !can(s.actor, "risk:read", { orgId })) return <PageHeader title="Audit" sub="Your role does not include audit checks." />;
  const f = await searchParams;
  const filters = { severity: f.severity, status: f.status, ruleId: f.ruleId, detection: f.detection, from: f.from, to: f.to };
  const { rows, counts, rules } = await listAlerts(s.actor, orgId, filters);
  const member = s.actor.persona !== "AUDITOR";
  const manage = can(s.actor, "risk:manage", { orgId }), integrity = can(s.actor, "audit_log:read", { orgId });
  const extra = await withTenant(ctxFor(s.actor, orgId), async (tx) => ({
    settings: manage ? await tx.$queryRaw<{ ruleId: string; enabled: boolean; severity: string | null; params: Record<string, number> }[]>`SELECT "ruleId", enabled, severity, params FROM audit_rule_settings WHERE "orgId" = ${orgId}::uuid` : [],
    batches: integrity ? await tx.integrityBatch.findMany({ where: { orgId }, orderBy: { batchNumber: "desc" }, take: 5 }) : [],
    lastScan: await tx.auditLog.findFirst({ where: { orgId, action: "risk.scan_completed" }, orderBy: { seq: "desc" }, select: { createdAt: true, after: true } }),
  }));
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v) as [string, string][]).toString();
  const OPEN = ["OPEN", "INVESTIGATING", "ACKNOWLEDGED"], RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2 };
  const open = rows.filter((r) => OPEN.includes(r.status)).sort((a, b) => (RANK[a.severity] ?? 3) - (RANK[b.severity] ?? 3) || b.detectedAt.getTime() - a.detectedAt.getTime());
  const week = open.filter((r) => r.detectedAt.getTime() > Date.now() - 7 * 86_400_000);
  const needs: Need[] = open.slice(0, 6).map((r) => ({ tone: r.severity === "CRITICAL" || r.severity === "HIGH" ? "danger" as const : "warn" as const, title: r.title, line: `${r.detection === "STATISTICAL" ? "Unusual for this business" : "A rule found an exact mismatch"} · noticed ${shortDate(r.detectedAt)}${r.stillDetected ? "" : " · no longer seen in the latest scan"}`, href: `/audit-intelligence/alerts/${r.id}`, action: "Have a look" }));
  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Verification / Audit intelligence" title="Audit" sub="Checks that run over your books. A signal is a reason to look, never proof that anything is wrong. Only a person can close one." />

      <Layer id="Where you stand">
        <Numbers>
          <SummaryCard label="Worth a look" value={String(open.length)} context={open.length ? `${counts.CRITICAL + counts.HIGH} marked important.` : "Nothing open."} href="#signals" linkLabel="See all signals" />
          <SummaryCard label="New this week" value={String(week.length)} context="Noticed in the last 7 days." />
          <SummaryCard label="Last check" value={extra.lastScan ? shortDate(extra.lastScan.createdAt) : "Never"} context={`${RULES.length} rules run over up to 3,000 bills from the last 400 days, plus every open bill.`} />
        </Numbers>
      </Layer>

      {/* Technical workspace (61.8%): every signal with filters; margin (38.2%): what to review first. */}
      <GoldenSplit sideLabel="Signals to review"
        main={<>
          <Layer id="signals" title="All signals" sub="Exact checks find a clear mismatch in a record; unusual-pattern checks compare with this business's own history.">
            <CountCards counts={counts} />
            <AlertFilters rules={rules} current={filters} action="/audit-intelligence" />
            <AlertTable rows={rows} />
            <nav className="flex flex-wrap gap-x-4 text-[0.875rem]">
              <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href="/audit-intelligence/graph">Who trades with whom (graph)</Link>
              <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href="/passport">Bill records and proofs</Link>
              <a className="inline-flex min-h-11 items-center font-medium text-[var(--brand)]" href={`/api/audit/report${qs ? `?${qs}` : ""}`}>Download report (CSV)</a>
            </nav>
          </Layer>
        </>}
        side={<>
          <Layer id="needs-h" title="Signals to review" sub="Most important first. Open one to see what was noticed and why.">
            <Needs needs={needs} clearTitle="Nothing worth a look right now" clearLine="No open signals. The checks run every day." />
            {member && can(s.actor, "risk:write", { orgId }) && (
              <div className={`${sec} flex flex-wrap items-center justify-between gap-3`}>
                <p className="text-[0.875rem] text-[var(--ink-2)]">Run the checks now instead of waiting for tonight. {extra.lastScan ? `Last run ${shortDate(extra.lastScan.createdAt)}.` : "Never run yet."}</p>
                <ScanButton />
              </div>
            )}
          </Layer>
        </>}
      />

      <MoreDetails title={`Rules (${RULES.length})`} sub={manage ? "Turn rules on or off and set thresholds" : "What each check looks for"}>
        {manage ? (
          <div className="overflow-x-auto"><table className="w-full text-left text-[0.875rem]"><thead className="text-[0.8125rem] text-[var(--muted)]"><tr><th className="px-3 py-1">Rule (on)</th><th className="px-3 py-1">Importance</th><th className="px-3 py-1">Thresholds</th><th /></tr></thead>
            <tbody>{RULES.map((r) => <RuleSettingRow key={r.id} rule={{ id: r.id, title: r.title, defaultSeverity: r.defaultSeverity, params: r.params }} setting={extra.settings.find((x) => x.ruleId === r.id) ?? null} />)}</tbody></table></div>
        ) : (
          <ul className="space-y-1.5 text-[0.875rem]">{RULES.map((r) => <li key={r.id}><span className="font-mono text-[0.75rem]">{r.id}</span> v{r.version} · {r.detection === "STATISTICAL" ? "unusual pattern" : "exact check"} · {r.title} — <span className="text-[var(--muted)]">{r.description}</span></li>)}</ul>
        )}
      </MoreDetails>

      {integrity && (
        <MoreDetails title="Change log seal" sub={extra.batches.length ? `Last sealed batch ${extra.batches[0].batchNumber} on ${shortDate(extra.batches[0].createdAt)}` : "No batch sealed yet"}>
          <p className="text-[0.875rem] text-[var(--ink-2)]">Every change is chained to the one before it (SHA-256), so a change made outside the app would break the chain. Checking recomputes every link in the database. Sealing adds a Merkle batch over new entries. Outside anchoring (a timestamp service or a blockchain) is <b>not</b> turned on: nothing has been anchored.</p>
          <div className="flex flex-wrap items-center gap-3"><VerifyChainButton />{can(s.actor, "audit_log:manage", { orgId }) && <SealBatchButton />}<a className="inline-flex min-h-11 items-center text-[0.875rem] font-medium text-[var(--brand)]" href="/api/integrity/export">Download proof bundle (JSON)</a></div>
          {extra.batches.length > 0 && <ul className="space-y-1 text-[0.8125rem]">{extra.batches.map((b) => <li key={b.id}>Batch {b.batchNumber}: entries {String(b.fromSeq)}–{String(b.toSeq)} · root <code>{b.rootHash.slice(0, 20)}…</code> · {shortDate(b.createdAt)} · not anchored</li>)}</ul>}
        </MoreDetails>
      )}
    </div>
  );
}
