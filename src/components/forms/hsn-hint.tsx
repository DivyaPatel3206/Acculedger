"use client";
import { useEffect, useRef, useState } from "react";

type Hit = { id: string; code: string; description: string; kind: string; builtIn?: boolean; matchedName?: string | null };

/**
 * Shows the HSN/SAC code for what is typed in a product/description field, while typing ("shoes" → 6403 …).
 * One tap fills the code field. Nothing is filled without that tap.
 */
export function HsnHint({ text, current, onUse }: { text: string; current?: string | null; onUse: (code: string) => void }) {
  const [hits, setHits] = useState<Hit[]>([]);
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => {
    const q = text.trim();
    if (q.length < 2) { setHits([]); return; }
    const t = setTimeout(async () => {
      ctl.current?.abort(); const ac = new AbortController(); ctl.current = ac;
      try {
        const r = await fetch(`/api/hsn/typeahead?q=${encodeURIComponent(q.slice(0, 100))}`, { signal: ac.signal });
        if (r.ok) setHits(((await r.json()) as { hits: Hit[] }).hits.slice(0, 3));
      } catch { /* aborted or offline: no hint */ }
    }, 250);
    return () => clearTimeout(t);
  }, [text]);
  if (!hits.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 text-xs" aria-live="polite">
      <span className="text-[var(--muted)]">HSN:</span>
      {hits.map((h) => (
        <button key={h.id} type="button" onClick={() => onUse(h.code)} title={h.description}
          className={`rounded border px-1.5 py-0.5 ${current === h.code ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--line)] hover:border-[var(--accent)]"}`}>
          <b className="tabular-nums">{h.code}</b> {h.description.length > 38 ? `${h.description.slice(0, 38)}…` : h.description}
        </button>
      ))}
    </div>
  );
}
