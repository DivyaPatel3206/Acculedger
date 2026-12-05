"use client";
import { useState } from "react";
import Link from "next/link";

/**
 * Bounded ego-graph rendered as SVG (no graph library is installed in this environment; the data shape matches
 * what Cytoscape/vis would take). Click a node or edge to see its details. Flagged edges are drawn thicker,
 * dashed-red AND labelled "⚠" so the state is never conveyed by colour alone.
 */
type Node = { id: string; label: string; kind: string; flagged: boolean; x: number; y: number };
type Txn = { id: string; invoiceId: string; invoiceNumber: string; totalPaise: string; taxPaise: string; date: string; status: string; paymentStatus: string; confirmation: string; openAlerts: number; maxSeverity: string | null };
type Edge = { id: string; from: string; to: string; count: number; totalPaise: string; taxPaise: string; flagged: boolean; maxSeverity: string | null; confirmed: number; pending: number; disputed: number; notShared: number; lastDate: string; txns: Txn[] };
const inr = (p: string) => { const n = BigInt(p); return `₹${(n / 100n).toLocaleString("en-IN")}.${String((n < 0n ? -n : n) % 100n).padStart(2, "0")}`; };
const S1 = "var(--chart-1)";

export function GraphView({ nodes, edges, selfId }: { nodes: Node[]; edges: Edge[]; selfId: string }) {
  const [sel, setSel] = useState<{ type: "node"; id: string } | { type: "edge"; id: string } | null>(null);
  const pos = new Map(nodes.map((n) => [n.id, n]));
  const max = edges.reduce((m, e) => (BigInt(e.totalPaise) > m ? BigInt(e.totalPaise) : m), 1n);
  const edge = sel?.type === "edge" ? edges.find((e) => e.id === sel.id) : null;
  const node = sel?.type === "node" ? pos.get(sel.id) : null;
  const nodeEdges = node ? edges.filter((e) => e.from === node.id || e.to === node.id) : [];
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_22rem]">
      <figure className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-2">
        <figcaption className="flex flex-wrap gap-3 px-2 text-xs text-[var(--muted)]">
          <span>Arrow = seller → buyer · width = value</span><span><svg width="24" height="6" aria-hidden><line x1="0" x2="24" y1="3" y2="3" stroke="var(--danger)" strokeWidth="3" strokeDasharray="5 3" /></svg> ⚠ open alert</span>
          <span>● platform business · ○ your own customer/supplier record</span>
        </figcaption>
        <svg viewBox="0 0 600 520" className="h-auto w-full" role="img" aria-label="Transaction graph. Use the list below for keyboard access.">
          <defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--chart-axis)" /></marker></defs>
          {edges.map((e) => {
            const a = pos.get(e.from)!, b = pos.get(e.to)!;
            const w = 1.5 + 5 * Number((BigInt(e.totalPaise) * 100n) / max) / 100;
            const off = e.from === selfId ? 6 : -6; // separate the two directions
            const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, nx = (-dy / len) * off, ny = (dx / len) * off;
            const sx = a.x + (dx / len) * 22 + nx, sy = a.y + (dy / len) * 22 + ny, ex = b.x - (dx / len) * 24 + nx, ey = b.y - (dy / len) * 24 + ny;
            return (
              <g key={e.id} className="cursor-pointer" onClick={() => setSel({ type: "edge", id: e.id })}>
                <line x1={sx} y1={sy} x2={ex} y2={ey} stroke={e.flagged ? "var(--danger)" : "var(--chart-axis)"} strokeWidth={e.flagged ? Math.max(3, w) : w} strokeDasharray={e.flagged ? "6 3" : undefined} markerEnd="url(#arr)" opacity={sel?.type === "edge" && sel.id !== e.id ? 0.4 : 1} />
                <line x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" strokeWidth={14}><title>{`${e.count} invoices, ${inr(e.totalPaise)}${e.flagged ? " — open alerts" : ""}`}</title></line>
                {e.flagged && <text x={(sx + ex) / 2} y={(sy + ey) / 2 - 4} fontSize={12} textAnchor="middle" fill="var(--danger)">⚠</text>}
              </g>
            );
          })}
          {nodes.map((n) => (
            <g key={n.id} className="cursor-pointer" onClick={() => setSel({ type: "node", id: n.id })}>
              <circle cx={n.x} cy={n.y} r={n.kind === "SELF" ? 26 : 18} fill={n.kind === "PARTY" ? "var(--surface-1)" : n.kind === "SELF" ? S1 : "var(--brand-soft)"} stroke={n.flagged ? "var(--danger)" : S1} strokeWidth={n.flagged ? 3 : 2} />
              <text x={n.x} y={n.y + (n.kind === "SELF" ? 42 : 32)} fontSize={11} textAnchor="middle" fill="var(--ink)">{n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}{n.flagged ? " ⚠" : ""}</text>
            </g>
          ))}
        </svg>
        <details className="px-2 text-xs"><summary className="cursor-pointer text-[var(--muted)]">List view (keyboard)</summary>
          <ul className="mt-1 space-y-1">{edges.map((e) => <li key={e.id}><button type="button" className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" onClick={() => setSel({ type: "edge", id: e.id })}>{pos.get(e.from)?.label} → {pos.get(e.to)?.label}: {e.count} invoices, {inr(e.totalPaise)}{e.flagged ? " ⚠" : ""}</button></li>)}</ul>
        </details>
      </figure>
      <aside className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-3 text-sm" aria-live="polite">
        {!sel && <p className="text-[var(--muted)]">Select a business or a relationship to see its transactions.</p>}
        {node && (
          <div className="space-y-2">
            <h2 className="font-semibold">{node.label}</h2>
            <p className="text-xs text-[var(--muted)]">{node.kind === "SELF" ? "Your organization" : node.kind === "PLATFORM_BUSINESS" ? "Business on AccuLedger (relationship confirmed through shared transactions)" : "Your own customer/supplier record"}</p>
            <ul className="space-y-1">{nodeEdges.map((e) => <li key={e.id}><button type="button" className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" onClick={() => setSel({ type: "edge", id: e.id })}>{e.from === node.id ? "Sold to" : "Bought from"} {pos.get(e.from === node.id ? e.to : e.from)?.label}: {e.count} · {inr(e.totalPaise)}</button></li>)}</ul>
          </div>
        )}
        {edge && (
          <div className="space-y-2">
            <h2 className="font-semibold">{pos.get(edge.from)?.label} → {pos.get(edge.to)?.label}</h2>
            <dl className="grid grid-cols-2 gap-1 text-xs">
              <dt className="text-[var(--muted)]">Invoices</dt><dd>{edge.count}</dd><dt className="text-[var(--muted)]">Value (incl. GST)</dt><dd>{inr(edge.totalPaise)}</dd>
              <dt className="text-[var(--muted)]">GST</dt><dd>{inr(edge.taxPaise)}</dd><dt className="text-[var(--muted)]">Last</dt><dd>{edge.lastDate}</dd>
              <dt className="text-[var(--muted)]">Buyer-confirmed</dt><dd>{edge.confirmed} confirmed · {edge.pending} pending · {edge.disputed} disputed · {edge.notShared} own record</dd>
              <dt className="text-[var(--muted)]">Risk</dt><dd>{edge.flagged ? `⚠ open alerts (worst: ${edge.maxSeverity?.toLowerCase()})` : "no open alerts"}</dd>
            </dl>
            <ul className="max-h-80 space-y-1 overflow-y-auto border-t border-[var(--line)] pt-2">
              {edge.txns.map((t) => (
                <li key={t.id} className="text-xs"><Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={`/passport/${t.invoiceId}`}>{t.invoiceNumber}</Link> · {t.date} · {inr(t.totalPaise)} (GST {inr(t.taxPaise)}) · {t.paymentStatus.toLowerCase().replace("_", " ")} · {t.confirmation.toLowerCase().replace("_", " ")}{t.openAlerts ? ` · ⚠ ${t.openAlerts} (${t.maxSeverity?.toLowerCase()})` : ""}</li>
              ))}
              {edge.count > edge.txns.length && <li className="text-xs text-[var(--muted)]">Showing latest {edge.txns.length} of {edge.count}.</li>}
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}
