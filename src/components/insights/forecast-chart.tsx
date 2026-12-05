/**
 * Server-rendered forecast chart: recorded monthly values (solid line) and the statistical forecast (dashed) with
 * its uncertainty band. One series hue (--chart-1, the validated palette in globals.css); recorded vs forecast is
 * distinguished by line style and the legend, never by colour alone. Native <title> tooltips and a table view.
 */
import { inr, monthLabel } from "@/lib/format";

const S1 = "var(--chart-1)";
const AXIS = "var(--chart-axis)", BASE = "var(--chart-base)";
type Pt = { period: string; value: number };
type Fp = Pt & { lower: number; upper: number };

export function ForecastChart({ title, history, points, level }: { title: string; history: Pt[]; points: Fp[]; level: number | null }) {
  const W = 640, H = 210, pad = { l: 8, r: 8, t: 10, b: 28 };
  const hist = history.slice(-12), all = [...hist.map((p) => p.period), ...points.map((p) => p.period)];
  const vals = [...hist.map((p) => p.value), ...points.flatMap((p) => [p.lower, p.upper, p.value])];
  const max = Math.max(1, ...vals), min = Math.min(0, ...vals);
  const x = (i: number) => pad.l + ((W - pad.l - pad.r) * (i + 0.5)) / all.length;
  const y = (v: number) => pad.t + ((H - pad.t - pad.b) * (max - v)) / (max - min || 1);
  const hp = hist.map((p, i) => `${x(i)},${y(p.value)}`).join(" ");
  const off = hist.length, last = hist[hist.length - 1];
  const fp = [last ? `${x(off - 1)},${y(last.value)}` : "", ...points.map((p, i) => `${x(off + i)},${y(p.value)}`)].filter(Boolean).join(" ");
  const band = points.length ? [...points.map((p, i) => `${x(off + i)},${y(p.upper)}`), ...[...points].reverse().map((p, i) => `${x(off + points.length - 1 - i)},${y(p.lower)}`)].join(" ") : "";
  return (
    <figure>
      <figcaption className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
        <span className="font-medium text-[var(--ink,inherit)]">{title}</span>
        <span className="flex gap-3">
          <span className="inline-flex items-center gap-1"><svg width="18" height="6" aria-hidden><line x1="0" x2="18" y1="3" y2="3" stroke={S1} strokeWidth="2" /></svg>Recorded</span>
          <span className="inline-flex items-center gap-1"><svg width="18" height="8" aria-hidden><rect width="18" height="8" fill={S1} opacity="0.15" /><line x1="0" x2="18" y1="4" y2="4" stroke={S1} strokeWidth="2" strokeDasharray="4 3" /></svg>Forecast{level ? ` (${Math.round(level * 100)}% range)` : ""}</span>
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${title}. Table view below.`}>
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke={BASE} strokeWidth={1} />
        {band && <polygon points={band} fill={S1} opacity={0.15} />}
        {hp && <polyline points={hp} fill="none" stroke={S1} strokeWidth={2} strokeLinejoin="round" />}
        {fp && points.length > 0 && <polyline points={fp} fill="none" stroke={S1} strokeWidth={2} strokeDasharray="5 4" />}
        {hist.map((p, i) => <circle key={p.period} cx={x(i)} cy={y(p.value)} r={8} fill="transparent"><title>{`${monthLabel(p.period)}: ${inr(p.value)} (recorded)`}</title></circle>)}
        {points.map((p, i) => (
          <g key={p.period}>
            <circle cx={x(off + i)} cy={y(p.value)} r={4} fill="var(--chart-dot)" stroke={S1} strokeWidth={2} />
            <circle cx={x(off + i)} cy={y(p.value)} r={10} fill="transparent"><title>{`${monthLabel(p.period)}: about ${inr(p.value)} (range ${inr(p.lower)} – ${inr(p.upper)})`}</title></circle>
          </g>
        ))}
        {all.map((m, i) => (i % 2 === 0 || all.length <= 8) && <text key={m} x={x(i)} y={H - 10} textAnchor="middle" fontSize={10} fill={AXIS}>{monthLabel(m)}</text>)}
      </svg>
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer text-[var(--muted)]">Table view</summary>
        <table className="mt-2 w-full text-right">
          <thead><tr><th className="text-left font-medium">Month</th><th className="font-medium">Value</th><th className="font-medium">Range</th></tr></thead>
          <tbody>
            {hist.map((p) => <tr key={p.period}><td className="text-left">{monthLabel(p.period)}</td><td>{inr(p.value)}</td><td className="text-[var(--muted)]">recorded</td></tr>)}
            {points.map((p) => <tr key={p.period} className="font-medium"><td className="text-left">{monthLabel(p.period)} (forecast)</td><td>{inr(p.value)}</td><td>{inr(p.lower)} – {inr(p.upper)}</td></tr>)}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
