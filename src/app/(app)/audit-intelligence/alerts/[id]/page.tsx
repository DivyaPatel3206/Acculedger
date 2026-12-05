import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { getAlert } from "@/server/audit/audit.service";
import { getLlm } from "@/server/llm";
import { NotFoundDbError } from "@/server/db/pg-errors";
import { DetectionBadge, SeverityBadge } from "@/components/audit/alert-table";
import { ExplainButton, InvestigationForm } from "@/components/audit/audit-forms";
import { humanize, inr, shortDate } from "@/lib/format";

const sec = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm";
type Fact = { label: string; value: string; expected?: string };
type Aff = { type: string; id: string; label: string; href?: string };
type Expl = { summary: string; benignExplanations: string[]; missingEvidence: string[]; investigationSteps: string[]; caution: string };

export default async function AlertPage({ params }: { params: Promise<{ id: string }> }) {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  const { id } = await params;
  if (!s || !orgId || !/^[0-9a-f-]{36}$/.test(id)) return <p>Not found.</p>;
  let d;
  try { d = await getAlert(s.actor, orgId, id); } catch (e) { if (e instanceof NotFoundDbError) return <p>Alert not found or outside your scope.</p>; throw e; }
  const a = d.alert, ev = a.evidence as { facts?: Fact[]; missingEvidence?: string[]; ruleTitle?: string }, aff = a.affected as Aff[];
  const who = (u: string | null) => (u ? d.people[u] ?? "a user" : "system");
  const latest = d.explanations.find((x) => x.status === "OK");
  return (
    <div className="max-w-5xl space-y-4">
      <p className="text-sm"><Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={s.actor.persona === "AUDITOR" ? "/auditor" : "/audit-intelligence"}>← Alerts</Link></p>
      <div className="flex flex-wrap items-center gap-2"><SeverityBadge s={a.severity} /><DetectionBadge d={a.detection} /><span className="text-sm">{humanize(a.status)}</span>{!a.stillDetected && <span className="text-xs text-[var(--muted)]">no longer detected by the latest scan</span>}</div>
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{a.title}</h1>
      <p className="text-xs text-[var(--muted)]">Rule <span className="font-mono">{a.ruleId}</span> v{a.ruleVersion ?? 1}{ev.ruleTitle ? ` — ${ev.ruleTitle}` : ""} · detected {shortDate(a.detectedAt)} · last seen {a.lastSeenAt ? shortDate(a.lastSeenAt) : "—"} · alert {a.id}</p>
      <p className="rounded border border-[var(--warn-line)] bg-[var(--warn-bg)] p-2 text-xs text-[var(--warn-ink)]">{a.detection === "STATISTICAL" ? "Statistical anomaly: unusual compared with this business's own history. Not an error and not evidence of wrongdoing." : "Deterministic check: the record's own figures or identifiers are inconsistent. This shows an error or inconsistency, not intent."}</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className={sec}><h2 className="mb-1 font-semibold">1 · Why was this flagged?</h2><p>{a.detail}</p></section>
        <section className={sec}><h2 className="mb-1 font-semibold">2 · Which facts and rule support it?</h2>
          <table className="w-full text-left text-xs"><thead className="text-[var(--muted)]"><tr><th>Fact</th><th>Found</th><th>Expected</th></tr></thead>
            <tbody>{(ev.facts ?? []).map((f, i) => <tr key={i} className="border-t border-[var(--line)] align-top"><td className="py-1 pr-2">{f.label}</td><td className="pr-2">{f.value}</td><td>{f.expected ?? "—"}</td></tr>)}</tbody></table>
        </section>
        <section className={sec}><h2 className="mb-1 font-semibold">3 · Which invoice/transaction is involved?</h2>
          <ul className="space-y-1">{aff.map((x) => <li key={`${x.type}${x.id}`}>{x.type === "invoice" ? <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={`/passport/${x.id}`}>{x.label} — Transaction Passport</Link> : x.href ? <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={x.href}>{x.label}</Link> : x.label}</li>)}</ul>
          {d.invoice ? <p className="mt-2 text-xs text-[var(--muted)]">{d.invoice.number} · {humanize(d.invoice.status)} · issued {shortDate(d.invoice.issueDate)} · total {inr(d.invoice.totalPaise)} (GST {inr(d.invoice.taxPaise)}) · paid {inr(d.invoice.paidPaise)}</p> : <p className="mt-2 text-xs text-[var(--muted)]">Transaction details are outside your permissions.</p>}
          {d.documents.length > 0 && <p className="mt-1 text-xs">Documents: {d.documents.map((x) => <Link key={x.id} className="mr-2 underline" href={`/ocr-upload/${x.id}`}>{x.fileName}</Link>)}</p>}
        </section>
        <section className={sec}><h2 className="mb-1 font-semibold">4 · What evidence is missing?</h2><ul className="list-disc pl-5">{(ev.missingEvidence ?? []).map((m) => <li key={m}>{m}</li>)}</ul></section>
      </div>
      <section className={sec}><h2 className="mb-1 font-semibold">5 · Who investigated it and what was the resolution?</h2>
        {a.resolvedAt ? <p className="mb-2"><b>{humanize(a.status)}</b> by {who(a.resolvedBy)} on {shortDate(a.resolvedAt)} · {humanize(a.resolutionCode ?? "")}: {a.resolutionNote}</p> : <p className="mb-2 text-[var(--muted)]">Not resolved yet.{a.assigneeUserId ? ` Assigned to ${who(a.assigneeUserId)}.` : ""}</p>}
        <ol className="space-y-1 border-l border-[var(--line)] pl-3 text-xs">{d.events.map((e) => <li key={e.id}><span className="text-[var(--muted)]">{new Date(e.createdAt).toLocaleString("en-IN")}</span> · {who(e.actorUserId)}{e.actorPersona === "AUDITOR" ? " (auditor)" : ""} · {humanize(e.kind)}{e.fromStatus ? ` ${humanize(e.fromStatus)} → ${humanize(e.toStatus ?? "")}` : ""}{e.body ? `: ${e.body}` : ""}</li>)}</ol>
        {d.canInvestigate && <div className="mt-3 border-t border-[var(--line)] pt-3"><InvestigationForm alertId={a.id} status={a.status} /></div>}
      </section>
      <section className={sec}><h2 className="mb-1 font-semibold">AI explanation (advisory)</h2>
        {latest ? (
          <div className="space-y-2">
            <p className="text-xs text-[var(--muted)]">Generated {new Date(latest.createdAt).toLocaleString("en-IN")} by {latest.provider}:{latest.model} · prompt {latest.promptVersion}. {(latest.explanation as Expl).caution}</p>
            <p>{(latest.explanation as Expl).summary}</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
              <div><h3 className="font-medium">Possible benign explanations</h3><ul className="list-disc pl-4">{(latest.explanation as Expl).benignExplanations.map((x) => <li key={x}>{x}</li>)}</ul></div>
              <div><h3 className="font-medium">Missing evidence</h3><ul className="list-disc pl-4">{(latest.explanation as Expl).missingEvidence.map((x) => <li key={x}>{x}</li>)}</ul></div>
              <div><h3 className="font-medium">Suggested investigation steps</h3><ol className="list-decimal pl-4">{(latest.explanation as Expl).investigationSteps.map((x) => <li key={x}>{x}</li>)}</ol></div>
            </div>
          </div>
        ) : <p className="text-[var(--muted)]">None yet. The rule evidence above is complete without it.</p>}
        {d.canInvestigate && <div className="mt-2"><ExplainButton alertId={a.id} configured={!!getLlm().generator} /></div>}
      </section>
    </div>
  );
}
