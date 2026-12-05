import Link from "next/link";
import { humanize, shortDate } from "@/lib/format";

/** Severity is always shown as text (+ icon), never colour alone. Status palette reserved for state. */
const SEV: Record<string, { icon: string; cls: string; label: string }> = {
  CRITICAL: { icon: "⛔", cls: "bg-[var(--danger-bg)] text-[var(--danger-ink)] border-[var(--danger-line)]", label: "Critical" },
  HIGH: { icon: "▲", cls: "bg-[var(--warn-bg)] text-[var(--warn-ink)] border-[var(--warn-line)]", label: "High" },
  MEDIUM: { icon: "◆", cls: "bg-[var(--warn-bg)] text-[var(--warn-ink)] border-[var(--warn-line)]", label: "Medium" },
  LOW: { icon: "●", cls: "bg-[var(--surface)] text-[var(--muted)] border-[var(--line-strong)]", label: "Low" },
  INFO: { icon: "ℹ", cls: "bg-[var(--surface)] text-[var(--muted)] border-[var(--line-strong)]", label: "Info" },
};
export function SeverityBadge({ s }: { s: string }) {
  const v = SEV[s] ?? SEV.INFO;
  return <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${v.cls}`}><span aria-hidden>{v.icon}</span>{v.label}</span>;
}
export function DetectionBadge({ d }: { d: string }) {
  return <span className="rounded border border-[var(--line)] px-1.5 py-0.5 text-xs" title={d === "STATISTICAL" ? "Unusual relative to history — a prompt to look, not an error" : "Exact check on the record"}>{d === "STATISTICAL" ? "Statistical anomaly" : d === "DETERMINISTIC" ? "Deterministic check" : humanize(d)}</span>;
}
export function CountCards({ counts }: { counts: Record<string, number> }) {
  const items: [string, string, string][] = [["CRITICAL", "Critical", "⛔"], ["HIGH", "High", "▲"], ["MEDIUM", "Medium", "◆"], ["NORMAL", "Normal / info", "●"]];
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Open alerts by severity">
      {items.map(([k, l, i]) => (
        <li key={k} className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-3">
          <p className="text-sm text-[var(--muted)]"><span aria-hidden>{i}</span> {l}</p>
          <p className="text-2xl font-semibold tabular-nums">{counts[k] ?? 0}</p>
          <p className="text-xs text-[var(--muted)]">open, investigating or acknowledged</p>
        </li>
      ))}
    </ul>
  );
}
export type AlertRow = { id: string; ruleId: string | null; kind: string; severity: string; status: string; title: string; detection: string; entityType: string | null; entityId: string | null; detectedAt: Date; stillDetected: boolean; resolutionCode: string | null };
export function AlertTable({ rows, base = "/audit-intelligence/alerts" }: { rows: AlertRow[]; base?: string }) {
  if (!rows.length) return <p className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm text-[var(--muted)]">No alerts match these filters.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface-0)]">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-[var(--line)] text-[var(--muted)]"><tr>{["Severity", "Alert", "Rule", "Type", "Record", "Detected", "Status"].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-[var(--line)] last:border-0 align-top">
              <td className="px-3 py-2"><SeverityBadge s={r.severity} /></td>
              <td className="px-3 py-2"><Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-0" href={`${base}/${r.id}`}>{r.title}</Link>{!r.stillDetected && <span className="ml-1 text-xs text-[var(--muted)]">(no longer detected)</span>}</td>
              <td className="px-3 py-2 font-mono text-xs">{r.ruleId ?? r.kind}</td>
              <td className="px-3 py-2"><DetectionBadge d={r.detection} /></td>
              <td className="px-3 py-2">{r.entityType === "invoice" && r.entityId ? <Link className="inline-flex min-h-11 items-center font-medium text-[var(--brand)] underline-offset-2 hover:underline sm:min-h-0" href={`/passport/${r.entityId}`}>Open bill</Link> : r.entityType ? humanize(r.entityType) : "—"}</td>
              <td className="px-3 py-2 whitespace-nowrap">{shortDate(r.detectedAt)}</td>
              <td className="px-3 py-2">{humanize(r.status)}{r.resolutionCode ? ` · ${humanize(r.resolutionCode)}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
/** GET filter form (server-rendered; no client JS needed). */
export function AlertFilters({ rules, current, action }: { rules: { id: string; title: string }[]; current: Record<string, string | undefined>; action: string }) {
  const sel = "rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-sm";
  return (
    <form method="get" action={action} className="flex flex-wrap items-end gap-2 text-sm" aria-label="Filter alerts">
      <label className="text-xs">Severity<br /><select name="severity" defaultValue={current.severity ?? ""} className={sel}><option value="">All</option>{["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}</select></label>
      <label className="text-xs">Status<br /><select name="status" defaultValue={current.status ?? ""} className={sel}><option value="">All</option>{["OPEN", "INVESTIGATING", "ACKNOWLEDGED", "RESOLVED", "DISMISSED"].map((s) => <option key={s} value={s}>{humanize(s)}</option>)}</select></label>
      <label className="text-xs">Alert type<br /><select name="ruleId" defaultValue={current.ruleId ?? ""} className={sel}><option value="">All rules</option>{rules.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
      <label className="text-xs">Detection<br /><select name="detection" defaultValue={current.detection ?? ""} className={sel}><option value="">Both</option><option value="DETERMINISTIC">Deterministic</option><option value="STATISTICAL">Statistical</option></select></label>
      <label className="text-xs">Detected from<br /><input type="date" name="from" defaultValue={current.from ?? ""} className={sel} /></label>
      <label className="text-xs">to<br /><input type="date" name="to" defaultValue={current.to ?? ""} className={sel} /></label>
      <button type="submit" className="min-h-11 rounded-lg bg-[var(--brand)] px-4 font-medium text-[var(--on-brand)] sm:min-h-10">Show</button>
    </form>
  );
}
