/**
 * Server-rendered SVG charts (no chart library is installed). Palette validated with the dataviz validator:
 * theme tokens --chart-1 / --chart-2 (globals.css): light #0d9488 / #c2410c on #ffffff (CVD ΔE 13.7, normal ΔE 27.1), dark #1aa293 / #d95926 on #161c1b (ΔE 13.6 / 26.9); all checks pass, both ≥ 3:1. Every chart has a legend for
 * ≥ 2 series, native per-bar hover titles, and a table view, so identity is never colour-alone.
 */
import { inr, monthLabel } from "@/lib/format";

const S1 = "var(--chart-1)", S2 = "var(--chart-2)";
export const AXIS = "var(--chart-axis)", BASE = "var(--chart-base)";
export type Series = { name: string; values: bigint[] };

/** Grouped monthly bars, one shared y-axis (same unit: rupees). Negative values (e.g. net credit notes) drop below the baseline. */
export function MonthlyBars({ title, months, series, caption }: { title: string; months: string[]; series: [Series] | [Series, Series]; caption: string }) {
  const W = 640, H = 200, pad = { l: 8, r: 8, t: 8, b: 28 };
  const all = series.flatMap((s) => s.values);
  const max = all.reduce((a, v) => (v > a ? v : a), 0n), min = all.reduce((a, v) => (v < a ? v : a), 0n);
  const span = max - min || 1n;
  const plotH = H - pad.t - pad.b, y = (v: bigint) => pad.t + Number(((max - v) * BigInt(Math.round(plotH * 1000))) / span) / 1000;
  const slot = (W - pad.l - pad.r) / months.length, bw = Math.max(3, Math.min(14, (slot - 6) / series.length - 2));
  const colors = [S1, S2];
  const empty = all.every((v) => v === 0n);
  return (
    <figure className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4">
      <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold">{title}</span>
        {series.length > 1 && (
          <span className="flex gap-3 text-xs text-[var(--muted)]">
            {series.map((s, i) => (
              <span key={s.name} className="inline-flex items-center gap-1"><span aria-hidden className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: colors[i] }} />{s.name}</span>
            ))}
          </span>
        )}
      </figcaption>
      <p className="mb-2 text-xs text-[var(--muted)]">{caption}</p>
      {empty ? <p className="py-8 text-center text-sm text-[var(--muted)]">No posted entries in this period.</p> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${title}. Table view below.`}>
          <line x1={pad.l} x2={W - pad.r} y1={y(0n)} y2={y(0n)} stroke={BASE} strokeWidth={1} />
          {months.map((m, i) => {
            const cx = pad.l + slot * i + slot / 2, x0 = cx - (series.length * (bw + 2)) / 2;
            return (
              <g key={m}>
                {series.map((s, j) => {
                  const v = s.values[i], top = y(v > 0n ? v : 0n), bot = y(v < 0n ? v : 0n), h = Math.max(v === 0n ? 0 : 1, bot - top);
                  return (
                    <rect key={s.name} x={x0 + j * (bw + 2)} y={top} width={bw} height={h} rx={2} fill={colors[j]}>
                      <title>{`${s.name}, ${monthLabel(m)}: ${inr(v)}`}</title>
                    </rect>
                  );
                })}
                {(i % 2 === 0 || months.length <= 6) && <text x={cx} y={H - 10} textAnchor="middle" fontSize={10} fill={AXIS}>{monthLabel(m)}</text>}
              </g>
            );
          })}
        </svg>
      )}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-[var(--muted)]">Table view</summary>
        <table className="mt-2 w-full text-right">
          <thead><tr><th className="text-left font-medium">Month</th>{series.map((s) => <th key={s.name} className="font-medium">{s.name}</th>)}</tr></thead>
          <tbody>{months.map((m, i) => <tr key={m}><td className="text-left">{monthLabel(m)}</td>{series.map((s) => <td key={s.name}>{inr(s.values[i])}</td>)}</tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}

/** Horizontal bars for a ranked breakdown (single series, values labelled directly). */
export function RankedBars({ title, rows, caption }: { title: string; rows: { label: string; value: bigint }[]; caption: string }) {
  const max = rows.reduce((a, r) => (r.value > a ? r.value : a), 0n) || 1n;
  return (
    <figure className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4">
      <figcaption className="font-medium">{title}</figcaption>
      <p className="mb-3 text-xs text-[var(--muted)]">{caption}</p>
      {rows.length === 0 ? <p className="text-sm text-[var(--muted)]">Nothing recorded in this period.</p> : (
        <ul className="space-y-2 text-sm">
          {rows.map((r) => (
            <li key={r.label} title={`${r.label}: ${inr(r.value)}`}>
              <div className="flex justify-between gap-2"><span className="truncate">{r.label}</span><span className="tabular-nums">{inr(r.value)}</span></div>
              <div className="mt-1 h-2 rounded bg-[var(--surface)]"><div className="h-2 rounded" style={{ width: `${Math.max(1, Number((r.value * 1000n) / max) / 10)}%`, background: S1 }} /></div>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}

/** Two quantities of the same unit side by side (e.g. receivables vs payables). */
export function CompareBars({ title, a, b, caption }: { title: string; a: { name: string; value: bigint }; b: { name: string; value: bigint }; caption: string }) {
  const max = [a.value, b.value].reduce((m, v) => (v > m ? v : m), 0n) || 1n;
  const w = (v: bigint) => `${Math.max(v > 0n ? 1 : 0, Number(((v < 0n ? 0n : v) * 1000n) / max) / 10)}%`;
  return (
    <figure className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4">
      <figcaption className="font-medium">{title}</figcaption>
      <p className="mb-3 text-xs text-[var(--muted)]">{caption}</p>
      {[[a, S1], [b, S2]].map(([x, c]) => {
        const v = x as { name: string; value: bigint };
        return (
          <div key={v.name} className="mb-2 text-sm" title={`${v.name}: ${inr(v.value)}`}>
            <div className="flex justify-between"><span>{v.name}</span><span className="tabular-nums">{inr(v.value)}</span></div>
            <div className="mt-1 h-3 rounded bg-[var(--surface)]"><div className="h-3 rounded" style={{ width: w(v.value), background: c as string }} /></div>
          </div>
        );
      })}
    </figure>
  );
}

export function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <li className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4">
      <p className="kicker">{label}</p>
      <p className="figure mt-gr-2 text-2xl font-medium">{value}</p>
      <p className="text-xs text-[var(--muted)]">{note}</p>
    </li>
  );
}
