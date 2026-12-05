/**
 * Dashboard tiles (theme tokens). Server components; each mini-visual has per-mark <title> hover text and the
 * tile states its numbers in words, so nothing depends on colour alone.
 */
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { inr, inrCompact, monthLabel } from "@/lib/format";

const TEAL = "var(--chart-1)", TRACK = "var(--surface-1b)";

/** Big number + a share bar with a marker (e.g. receivables as a share of open balances). */
export function ShareTile({ value, label, share, shareLabel, note }: { value: string; label: string; share: number | null; shareLabel: string; note: string }) {
  const pct = share == null ? null : Math.max(0, Math.min(100, Math.round(share * 100)));
  return (
    <li className="panel flex flex-col gap-3 p-5">
      <p className="text-2xl font-semibold tabular-nums sm:text-[28px]">{value}</p>
      <div className="flex items-baseline justify-between text-sm text-[var(--muted)]">
        <span>{label}</span>
        {pct != null && <span className="tabular-nums text-[var(--ink)]">{pct}%</span>}
      </div>
      {pct != null && (
        <div className="relative h-2 rounded-full" style={{ background: `linear-gradient(90deg, ${TEAL} 0%, ${TEAL} ${pct}%, ${TRACK} ${pct}%, ${TRACK} 100%)` }} title={`${shareLabel}: ${pct}%`}>
          <span aria-hidden className="absolute -top-1.5 h-5 w-0.5 rounded bg-[var(--ink)]" style={{ left: `calc(${pct}% - 1px)` }} />
        </div>
      )}
      <p className="text-xs text-[var(--muted)]">{pct != null ? `${shareLabel}. ` : ""}{note}</p>
    </li>
  );
}

/** Big number + a strip of thin monthly bars (the most recent months brighter). */
export function StripTile({ value, label, months, values, note }: { value: string; label: string; months: string[]; values: bigint[]; note: string }) {
  const max = values.reduce((a, v) => (v > a ? v : a), 0n) || 1n;
  return (
    <li className="panel flex flex-col gap-3 p-5">
      <p className="text-2xl font-semibold tabular-nums sm:text-[28px]">{value}</p>
      <p className="text-sm text-[var(--muted)]">{label}</p>
      <div className="flex h-9 items-end gap-[3px]" role="img" aria-label={`${label} by month: ${months.map((m, i) => `${monthLabel(m)} ${inrCompact(values[i])}`).join(", ")}`}>
        {values.map((v, i) => {
          const h = v <= 0n ? 6 : Math.max(10, Number((v * 100n) / max));
          return (
            <span key={months[i]} className="flex-1 rounded-sm" style={{ height: `${h}%`, background: TEAL, opacity: i >= values.length - 3 ? 1 : 0.45 }} title={`${monthLabel(months[i])}: ${inr(v)}`} />
          );
        })}
      </div>
      <p className="text-xs text-[var(--muted)]">{note}</p>
    </li>
  );
}

/** Big number + mini columns labelled by month initial. */
export function ColumnsTile({ value, label, months, values, note }: { value: string; label: string; months: string[]; values: bigint[]; note: string }) {
  const m = months.slice(-7), v = values.slice(-7);
  const max = v.reduce((a, x) => (x > a ? x : a), 0n) || 1n;
  return (
    <li className="panel flex flex-col gap-3 p-5">
      <p className="text-2xl font-semibold tabular-nums sm:text-[28px]">{value}</p>
      <p className="text-sm text-[var(--muted)]">{label}</p>
      <div className="flex items-end gap-1" role="img" aria-label={`${label}, last ${m.length} months: ${m.map((mm, i) => `${monthLabel(mm)} ${inrCompact(v[i])}`).join(", ")}`}>
        {v.map((x, i) => (
          <div key={m[i]} className="flex flex-1 flex-col items-center gap-1" title={`${monthLabel(m[i])}: ${inr(x)}`}>
            <div className="flex h-8 w-full items-end border-b border-[var(--line-strong)]">
              <span className="w-full rounded-t-sm" style={{ height: `${x <= 0n ? 0 : Math.max(12, Number((x * 100n) / max))}%`, background: TEAL, opacity: i === v.length - 1 ? 1 : 0.5 }} />
            </div>
            <span className="text-[10px] text-[var(--muted)]">{monthLabel(m[i]).slice(0, 1)}</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-[var(--muted)]">{note}</p>
    </li>
  );
}

/** One tall attention card in the side panel: big uppercase label, teal sub-line, chevron link. */
export function AttentionCard({ title, line, href, tone = "accent" }: { title: string; line: string; href: string; tone?: "accent" | "warn" | "danger" | "muted" }) {
  const color = { accent: "text-[var(--accent)]", warn: "text-[var(--warn-ink)]", danger: "text-[var(--danger-ink)]", muted: "text-[var(--muted)]" }[tone];
  return (
    <li>
      <Link href={href} className="group block rounded-2xl border border-[var(--line)] bg-[var(--surface-0)] p-5 transition-colors hover:border-[var(--line-strong)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
        <p className="text-[26px] font-semibold uppercase leading-none tracking-wide text-[var(--ink)]/90">{title}</p>
        <p className={`mt-5 flex items-center justify-between gap-2 text-sm ${color}`}>
          <span>{line}</span>
          <ChevronRight size={16} aria-hidden className="transition-transform group-hover:translate-x-0.5" />
        </p>
      </Link>
    </li>
  );
}
