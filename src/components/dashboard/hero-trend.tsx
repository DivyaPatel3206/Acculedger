"use client";
/**
 * Dashboard hero: monthly net sales (line) over recorded cash in (bars), one shared rupee axis.
 * Line and bars are told apart by mark shape and the legend, not colour alone; hover/focus shows a crosshair and a
 * tooltip with both values; a table view carries every number. Colours: --chart-1 (line) and --chart-2 (bars), the
 * validated theme palette; ticks in --chart-axis. Values arrive as paise strings (server → client).
 */
import { useEffect, useId, useRef, useState } from "react";
import { inr, inrCompact, inrWhole, monthLabel } from "@/lib/format";

type Props = { months: string[]; line: string[]; bars: string[]; lineName: string; barName: string; caption: string; initialRange?: 6 | 12; title?: string };
const LINE = "var(--chart-1)", BAR = "var(--chart-2)";
const H = 300, pad = { l: 52, r: 28, t: 24, b: 30 };

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v)), m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
}

export function HeroTrend({ months, line, bars, lineName, barName, caption, initialRange, title }: Props) {
  const [range, setRange] = useState<6 | 12>(initialRange ?? (months.length >= 12 ? 12 : 6));
  const [hover, setHover] = useState<number | null>(null);
  // Draw at the container's real width so tick text stays 11px on phones instead of scaling down with the SVG.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(760);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(300, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const gid = useId().replace(/:/g, "");
  const n = Math.min(range, months.length);
  const m = months.slice(-n), L = line.slice(-n).map(BigInt), B = bars.slice(-n).map(BigInt);
  const total = L.reduce((a, v) => a + v, 0n);
  const prev = months.length >= 2 * n ? line.slice(-2 * n, -n).map(BigInt).reduce((a, v) => a + v, 0n) : null;
  const change = prev && prev > 0n ? Number(((total - prev) * 1000n) / prev) / 10 : null;

  const geo = (() => {
    const vals = [...L, ...B].map((v) => Number(v));
    const min = Math.min(0, ...vals), max = niceMax(Math.max(...vals, 1));
    const plotW = W - pad.l - pad.r, plotH = H - pad.t - pad.b;
    const x = (i: number) => pad.l + (n <= 1 ? plotW / 2 : (plotW * i) / (n - 1));
    const y = (v: number) => pad.t + plotH * (1 - (v - min) / (max - min || 1));
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + (max - min) * f);
    return { x, y, ticks, plotW, bw: Math.max(3, Math.min(10, plotW / n / 3)), every: plotW / n < 44 ? 3 : plotW / n < 70 ? 2 : 1 };
  })();

  const pts = L.map((v, i) => `${geo.x(i)},${geo.y(Number(v))}`).join(" ");
  const area = n ? `${geo.x(0)},${geo.y(0)} ${pts} ${geo.x(n - 1)},${geo.y(0)}` : "";
  const empty = L.every((v) => v === 0n) && B.every((v) => v === 0n);
  const hv = hover; // tooltip and crosshair only while a month is hovered or focused

  return (
    <section className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6" aria-labelledby={`${gid}-t`}>
      <div className="relative flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={`${gid}-t`} className="text-[0.9375rem] font-medium text-[var(--ink-2)]">{title ?? `${lineName}, last ${n} months`}</h2>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-[2rem] font-semibold leading-[2.5rem]">{inrWhole(total)}</span>
            {change != null && (
              <span className="pill whitespace-nowrap">
                {change >= 0 ? "▲" : "▼"} {Math.abs(change)}% vs previous {n} months
              </span>
            )}
          </p>
          <p className="mt-1 max-w-xl text-xs text-[var(--muted)]">{caption}</p>
        </div>
        <div className="flex items-center gap-2" role="group" aria-label="Period">
          {([6, 12] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={range === r}
              disabled={months.length < r && r === 12}
              onClick={() => setRange(r)}
              className={`min-h-11 rounded-lg border px-3 sm:min-h-9 text-[0.8125rem] transition-colors disabled:opacity-40 ${range === r ? "border-[var(--brand)] bg-[var(--brand-soft)] font-medium text-[var(--brand)]" : "border-[var(--line-strong)] bg-[var(--surface-0)] text-[var(--ink-2)] hover:text-[var(--ink)]"}`}
            >
              {r} months
            </button>
          ))}
        </div>
      </div>

      <div className="relative mt-3 flex flex-wrap gap-4 text-xs text-[var(--muted)]">
        <span className="inline-flex items-center gap-1.5"><svg width="18" height="6" aria-hidden><line x1="0" x2="18" y1="3" y2="3" stroke={LINE} strokeWidth="2" /></svg>{lineName}</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><rect width="4" height="10" x="3" rx="1.5" fill={BAR} /></svg>{barName}</span>
      </div>

      {empty ? (
        <p className="relative py-16 text-center text-sm text-[var(--muted)]">Nothing posted in this period yet. Confirm an invoice or record a payment to see the trend.</p>
      ) : (
        <div className="relative" ref={box}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-auto w-full touch-none select-none"
            role="img"
            aria-label={`${lineName} and ${barName} by month. Table view below.`}
            onMouseLeave={() => setHover(null)}
          >
            <defs>
              <linearGradient id={`${gid}-a`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor={LINE} stopOpacity="0.16" />
                <stop offset="1" stopColor={LINE} stopOpacity="0" />
              </linearGradient>
            </defs>
            {geo.ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={W - pad.r} y1={geo.y(t)} y2={geo.y(t)} stroke="var(--chart-grid)" />
                <text x={pad.l - 8} y={geo.y(t) + 4} textAnchor="end" fontSize={11} fill="var(--chart-axis)">{inrCompact(Math.round(t))}</text>
              </g>
            ))}
            {B.map((v, i) => {
              const top = geo.y(Math.max(0, Number(v))), base = geo.y(0);
              return <rect key={m[i]} x={geo.x(i) - geo.bw / 2} y={Math.min(top, base)} width={geo.bw} height={Math.max(Number(v) === 0 ? 0 : 1, Math.abs(base - top))} rx={2} fill={BAR} opacity={hv === null || hv === i ? 0.85 : 0.45} />;
            })}
            <polygon points={area} fill={`url(#${gid}-a)`} />
            <polyline points={pts} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {hv != null && (
              <g pointerEvents="none">
                <line x1={geo.x(hv)} x2={geo.x(hv)} y1={pad.t} y2={H - pad.b} stroke={LINE} strokeOpacity={0.5} strokeDasharray="3 4" />
                <circle cx={geo.x(hv)} cy={geo.y(Number(L[hv]))} r={6} fill={LINE} stroke="var(--chart-dot)" strokeWidth={2} />
                <circle cx={geo.x(hv)} cy={geo.y(Number(L[hv]))} r={14} fill={LINE} opacity={0.18} />
              </g>
            )}
            {m.map((mm, i) => (
              <text key={mm} x={geo.x(i)} y={H - 8} textAnchor={i === n - 1 && n > 1 ? "end" : i === 0 && n > 1 ? "start" : "middle"} fontSize={11} fill="var(--chart-axis)">{(n - 1 - i) % geo.every === 0 ? monthLabel(mm) : ""}</text>
            ))}
            {/* hit targets wider than the marks: one column per month */}
            {m.map((mm, i) => (
              <rect
                key={`h-${mm}`}
                x={geo.x(i) - geo.plotW / Math.max(1, n - 1) / 2}
                y={pad.t}
                width={geo.plotW / Math.max(1, n - 1)}
                height={H - pad.t - pad.b}
                fill="transparent"
                tabIndex={0}
                aria-label={`${monthLabel(mm)}: ${lineName} ${inr(L[i])}, ${barName} ${inr(B[i])}`}
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
              />
            ))}
          </svg>
          {hv != null && (
            <div
              className={`pointer-events-none absolute -translate-y-full whitespace-nowrap rounded-xl border border-[var(--line)] bg-[var(--surface-0)] px-3 py-2 text-xs shadow-[var(--shadow-float)] ${geo.x(hv) > W * 0.7 ? "-translate-x-full" : geo.x(hv) < W * 0.3 ? "" : "-translate-x-1/2"}`}
              style={{ left: geo.x(hv) + (geo.x(hv) > W * 0.7 ? -12 : geo.x(hv) < W * 0.3 ? 12 : 0), top: Math.max(pad.t + 60, geo.y(Number(L[hv]))) - 14 }}
            >
              <p className="font-medium text-[var(--ink)]">{monthLabel(m[hv])}</p>
              <p className="tabular-nums text-[var(--ink)]">{lineName}: {inr(L[hv])}</p>
              <p className="tabular-nums text-[var(--muted)]">{barName}: {inr(B[hv])}</p>
            </div>
          )}
        </div>
      )}
      <details className="relative mt-2 text-xs">
        <summary className="cursor-pointer">Table view</summary>
        <table className="mt-2 w-full text-right tabular-nums">
          <thead><tr><th className="text-left">Month</th><th>{lineName}</th><th>{barName}</th></tr></thead>
          <tbody>{m.map((mm, i) => <tr key={mm}><td className="text-left">{monthLabel(mm)}</td><td>{inr(L[i])}</td><td>{inr(B[i])}</td></tr>)}</tbody>
        </table>
      </details>
    </section>
  );
}
