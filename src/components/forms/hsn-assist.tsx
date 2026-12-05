"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { confirmHsnAction, rejectHsnAction, searchHsnAction, suggestHsnAction } from "@/server/hsn/actions";

type Cand = { id: string; code: string; description: string; kind: string; score: number; path?: { code: string; description: string }[] };
type Sug = { suggestionId: string; candidates: Cand[]; suggestedId: string | null; confidence: number | null; uncertain: boolean; reasons: string[]; rationale: string | null; source: "retrieval" | "model"; master: { versionLabel: string; isSample: boolean; source: string } | null };
const REASON: Record<string, string> = {
  TOO_SHORT: "The description is too short to classify.", TOO_GENERIC: "The description is too generic (say what it is and what it is made of).",
  NO_MASTER_DATA: "No HSN/SAC master has been imported yet.", NO_CANDIDATES: "No stored code matched this description.", EVERYDAY_NAME_SEVERAL: "This name can fall under more than one heading (e.g. by material); pick the one that fits.",
  WEAK_MATCH: "Only weak text matches.", CLOSE_ALTERNATIVES: "Several codes match about equally well.", CHAPTER_LEVEL_ONLY: "Only a chapter-level code matched.",
  LOW_MODEL_CONFIDENCE: "The model was not confident.", MODEL_FOUND_NO_FIT: "The model found none of the candidates suitable.",
};
const reasonText = (r: string) => (r.startsWith("MODEL_UNAVAILABLE") ? "AI ranking unavailable; showing text-search results only." : REASON[r] ?? r);

/**
 * Suggests HSN/SAC codes from the stored master and requires a person to choose. `onPick` (invoice review) fills a
 * field; with a productId the confirmed code is saved on the product.
 */
export function HsnAssist({ description, productId, onPick, compact }: { description: string; productId?: string; onPick?: (code: string) => void; compact?: boolean }) {
  const r = useRouter();
  const [s, setS] = useState<Sug | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Cand[] | null>(null);
  const [busy, start] = useTransition();
  const suggest = () => start(async () => {
    setMsg(null); setFound(null);
    const x = await suggestHsnAction(description, productId);
    if (!x.ok) return setMsg(x.message);
    setS(x);
  });
  const choose = (c: Cand) => start(async () => {
    if (!s) return;
    const x = await confirmHsnAction(s.suggestionId, c.id);
    if (!x.ok) return setMsg(x.message);
    setMsg(`${x.code} confirmed by you.${x.gstRateBp === null ? " The master has no GST rate for it: set the rate yourself." : ""}`);
    onPick?.(x.code); setS(null);
    if (productId) r.refresh();
  });
  const search = (text = q) => start(async () => { const x = await searchHsnAction(text); if (!x.ok) setMsg(x.message); else setFound(x.candidates); });
  // Day 9: results update as you type (binary-search index on the server), after a short pause.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onType = (v: string) => {
    setQ(v);
    if (timer.current) clearTimeout(timer.current);
    if (v.trim().length >= 1) timer.current = setTimeout(() => search(v), 150); else setFound(null);
  };
  const row = (c: Cand) => (
    <li key={c.id} className={`flex items-start justify-between gap-2 rounded border p-2 ${s?.suggestedId === c.id ? "border-[var(--accent)]" : "border-[var(--line)]"}`}>
      <span><b>{c.code}</b> <span className="text-[var(--muted)]">{c.kind} · match {c.score.toFixed(2)}</span><br />{c.description}
        {c.path && c.path.length > 0 && <><br /><span className="text-[var(--muted)]">{c.path.map((p) => `${p.code} ${p.description.slice(0, 40)}`).join(" › ")}</span></>}</span>
      <Button variant="ghost" disabled={busy} onClick={() => choose(c)}>Use</Button>
    </li>
  );
  return (
    <div className={compact ? "text-xs" : "text-sm"}>
      <Button variant="ghost" type="button" disabled={busy || description.trim().length < 2} onClick={suggest}>{busy && !s ? "Searching…" : "Suggest HSN/SAC"}</Button>
      {s && (
        <div className="mt-2 space-y-2 rounded border border-[var(--line)] bg-[var(--card)] p-2">
          {s.master?.isSample && <p className="rounded bg-[var(--warn-bg)] px-2 py-1 text-[var(--warn-ink)]">Sample master data ({s.master.versionLabel}): not authoritative. Import the official HSN/SAC master before relying on suggestions.</p>}
          <p className="text-[var(--muted)]">
            {s.suggestedId ? `Suggested by ${s.source === "model" ? "AI ranking of the stored matches" : "text search"}${s.confidence !== null ? ` (confidence ${Math.round(s.confidence * 100)}%, a heuristic)` : ""}.` : "No suggestion."}
            {" "}You must choose; nothing is applied until you do.
          </p>
          {s.uncertain && <ul className="list-disc pl-5 text-[var(--warn-ink)]">{s.reasons.map((x) => <li key={x}>{reasonText(x)}</li>)}</ul>}
          {s.rationale && <p><span className="text-[var(--muted)]">Model's reason:</span> {s.rationale}</p>}
          <ul className="space-y-1">{s.candidates.map(row)}</ul>
          <div className="flex gap-2">
            <input aria-label="Search HSN/SAC" placeholder="Type a code or words: results appear as you type" className="flex-1 rounded border border-[var(--line)] px-2 py-1" value={q} onChange={(e) => onType(e.target.value)} />
            <Button variant="ghost" disabled={busy} onClick={() => start(async () => { await rejectHsnAction(s.suggestionId); setS(null); setMsg("Dismissed."); })}>None of these</Button>
          </div>
          {found && <ul className="space-y-1">{found.length === 0 ? <li className="text-[var(--muted)]">No matches.</li> : found.map(row)}</ul>}
          <p className="text-[var(--muted)]">Classification depends on the tariff&apos;s section and chapter notes. Check with your tax adviser when unsure.</p>
        </div>
      )}
      {msg && <p role="status" className="mt-1">{msg}</p>}
    </div>
  );
}
