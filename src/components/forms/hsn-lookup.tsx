"use client";
import { useEffect, useId, useRef, useState } from "react";

type Hit = { id: string; code: string; description: string; kind: string; path: { code: string; description: string }[]; builtIn?: boolean; matchedName?: string | null };

/**
 * Type a product name or code; matching HSN/SAC codes appear as you type (binary search over the full master on the
 * server). Arrow keys move, Enter picks. Picking only fills a value: a person still confirms a product's code.
 */
export function HsnLookup({ onPick, placeholder = "Type a product (e.g. cotton yarn) or a code (e.g. 5402)", initial = "" }: { onPick?: (h: Hit) => void; placeholder?: string; initial?: string }) {
  const [q, setQ] = useState(initial.slice(0, 80)), [hits, setHits] = useState<Hit[]>([]), [size, setSize] = useState<number | null>(null);
  const [active, setActive] = useState(0), [picked, setPicked] = useState<Hit | null>(null), [err, setErr] = useState<string | null>(null);
  const listId = useId();
  const ctl = useRef<AbortController | null>(null);
  useEffect(() => {
    const text = q.trim();
    if (!text) { setHits([]); return; }
    const t = setTimeout(async () => {
      ctl.current?.abort(); const ac = new AbortController(); ctl.current = ac;
      try {
        const r = await fetch(`/api/hsn/typeahead?q=${encodeURIComponent(text)}`, { signal: ac.signal });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { hits: Hit[]; size: number };
        setHits(j.hits); setSize(j.size); setActive(0); setErr(null);
      } catch (e) { if ((e as Error).name !== "AbortError") setErr("Search is unavailable right now."); }
    }, 120);
    return () => clearTimeout(t);
  }, [q]);
  const pick = (h: Hit) => { setPicked(h); setHits([]); onPick?.(h); };
  return (
    <div className="relative text-sm">
      <input
        role="combobox" aria-expanded={hits.length > 0} aria-controls={listId} aria-autocomplete="list" aria-label="Find an HSN/SAC code"
        className="w-full rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1.5" placeholder={placeholder} value={q}
        onChange={(e) => { setQ(e.target.value); setPicked(null); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
          else if (e.key === "Enter" && hits[active]) { e.preventDefault(); pick(hits[active]); }
          else if (e.key === "Escape") setHits([]);
        }}
      />
      {hits.length > 0 && (
        <ul id={listId} role="listbox" className="absolute z-20 mt-1 max-h-80 w-full overflow-auto rounded border border-[var(--line)] bg-[var(--surface)] shadow-lg">
          {hits.map((h, i) => (
            <li key={h.id} role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); pick(h); }}
              className={`cursor-pointer px-2 py-1.5 ${i === active ? "bg-[var(--card)]" : ""}`}>
              <b className="tabular-nums">{h.code}</b> <span className="text-xs text-[var(--muted)]">{h.kind}{h.matchedName ? ` · for "${h.matchedName}"` : ""}{h.builtIn ? " · built-in heading" : ""}</span> {h.description}
              {h.path.length > 0 && <div className="truncate text-xs text-[var(--muted)]">{h.path.map((p) => `${p.code} ${p.description}`).join(" › ")}</div>}
            </li>
          ))}
        </ul>
      )}
      {q.trim() && hits.length === 0 && !picked && !err && size !== null && <p className="mt-1 text-xs text-[var(--muted)]">No match in {size.toLocaleString("en-IN")} codes. Try fewer or different words.</p>}
      {picked && <p className="mt-1 text-xs">Picked <b>{picked.code}</b>: {picked.description}{picked.code.length === 4 ? ". 4 digits are enough on invoices if last year's turnover was up to ₹5 crore; above that, use the 6-digit code under it." : ""}</p>}
      {err && <p className="mt-1 text-xs text-[var(--danger-ink)]">{err}</p>}
    </div>
  );
}
