/**
 * Transaction graph shaping. Pure. The viewer's organization is the centre; nodes are its direct counterparties
 * only (no second-degree relationships). Platform businesses appear as businesses; off-platform parties are the
 * viewer's own customers/suppliers. Edges are directed seller → buyer and aggregate the bounded transaction set.
 */
export type EdgeTxn = {
  id: string; invoiceId: string; invoiceNumber: string; direction: "OUT" | "IN"; // OUT = viewer sold, IN = viewer bought
  counterpartyKey: string; counterpartyLabel: string; counterpartyKind: "PLATFORM_BUSINESS" | "PARTY";
  totalPaise: bigint; taxPaise: bigint; date: string; status: string; paymentStatus: string;
  confirmation: "CONFIRMED" | "PENDING" | "DISPUTED" | "NOT_SHARED"; openAlerts: number; maxSeverity: string | null;
};
export type GraphNode = { id: string; label: string; kind: "SELF" | "PLATFORM_BUSINESS" | "PARTY"; flagged: boolean; x: number; y: number };
export type GraphEdge = {
  id: string; from: string; to: string; count: number; totalPaise: bigint; taxPaise: bigint; flagged: boolean; maxSeverity: string | null;
  confirmed: number; pending: number; disputed: number; notShared: number; lastDate: string; txns: EdgeTxn[];
};
export const MAX_NODES = 40, MAX_TXNS_PER_EDGE = 25;
const SEV = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"];
const worse = (a: string | null, b: string | null) => (a == null ? b : b == null ? a : SEV.indexOf(a) <= SEV.indexOf(b) ? a : b);

export function buildGraph(self: { id: string; label: string }, txns: readonly EdgeTxn[], opts: { flaggedOnly?: boolean } = {}) {
  const groups = new Map<string, EdgeTxn[]>();
  for (const t of txns) {
    if (opts.flaggedOnly && !t.openAlerts) continue;
    const k = `${t.direction}|${t.counterpartyKey}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const byCp = new Map<string, { label: string; kind: EdgeTxn["counterpartyKind"]; total: bigint }>();
  for (const t of txns) {
    const c = byCp.get(t.counterpartyKey) ?? { label: t.counterpartyLabel, kind: t.counterpartyKind, total: 0n };
    c.total += t.totalPaise; byCp.set(t.counterpartyKey, c);
  }
  const kept = [...byCp.entries()].filter(([k]) => [...groups.keys()].some((g) => g.endsWith(`|${k}`))).sort((a, b) => (b[1].total === a[1].total ? a[1].label.localeCompare(b[1].label) : b[1].total > a[1].total ? 1 : -1));
  const truncated = Math.max(0, kept.length - MAX_NODES);
  const shown = kept.slice(0, MAX_NODES);
  const R = 220, cx = 300, cy = 260;
  const nodes: GraphNode[] = [{ id: self.id, label: self.label, kind: "SELF", flagged: false, x: cx, y: cy }];
  shown.forEach(([k, c], i) => {
    const a = (2 * Math.PI * i) / Math.max(1, shown.length) - Math.PI / 2;
    nodes.push({ id: k, label: c.label, kind: c.kind, flagged: false, x: Math.round(cx + R * Math.cos(a)), y: Math.round(cy + R * Math.sin(a)) });
  });
  const ids = new Set(nodes.map((n) => n.id));
  const edges: GraphEdge[] = [];
  for (const [k, list] of groups) {
    const [dir, cp] = k.split("|");
    if (!ids.has(cp)) continue;
    const sorted = [...list].sort((a, b) => (a.date < b.date ? 1 : -1));
    const e: GraphEdge = {
      id: k, from: dir === "OUT" ? self.id : cp, to: dir === "OUT" ? cp : self.id, count: list.length,
      totalPaise: list.reduce((s, t) => s + t.totalPaise, 0n), taxPaise: list.reduce((s, t) => s + t.taxPaise, 0n),
      flagged: list.some((t) => t.openAlerts > 0), maxSeverity: list.reduce<string | null>((m, t) => worse(m, t.maxSeverity), null),
      confirmed: list.filter((t) => t.confirmation === "CONFIRMED").length, pending: list.filter((t) => t.confirmation === "PENDING").length,
      disputed: list.filter((t) => t.confirmation === "DISPUTED").length, notShared: list.filter((t) => t.confirmation === "NOT_SHARED").length,
      lastDate: sorted[0]?.date ?? "", txns: sorted.slice(0, MAX_TXNS_PER_EDGE),
    };
    edges.push(e);
    if (e.flagged) for (const n of nodes) if (n.id === cp) n.flagged = true;
  }
  return { nodes, edges, truncatedNodes: truncated };
}
