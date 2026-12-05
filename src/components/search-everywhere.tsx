"use client";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Box, Building2, CornerDownLeft, Hash, Receipt, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { inr, shortDate } from "@/lib/format";
import { StatusPill, statusOf } from "@/components/ui/status";
import type { SearchResult } from "@/server/search/search.service";

/**
 * Search everywhere (design spec, Phase 2): one box finds bills, parties, products, payments, HSN codes and places,
 * shown as chips. Press "/" anywhere (outside a text field) to open it; arrows move, Enter opens, Esc closes.
 */
type Row = { key: string; group: string; href: string; icon: typeof Search; title: string; sub: string; right?: React.ReactNode };

function rowsOf(r: SearchResult | null): Row[] {
  if (!r) return [];
  const rows: Row[] = [];
  for (const b of r.bills) {
    const st = statusOf(b.status, { overdue: b.overdue });
    rows.push({ key: `b${b.id}`, group: "Bills", href: `/passport/${b.id}`, icon: Receipt, title: b.number, sub: `${b.kind === "SALES" ? "Sent to" : "From"} ${b.party ?? "unknown party"}${b.dueDate ? ` · due ${shortDate(b.dueDate)}` : ""}`,
      right: <><span className="font-semibold">{inr(BigInt(b.totalPaise))}</span><StatusPill tone={st.tone}>{st.label}</StatusPill></> });
  }
  for (const p of r.parties) rows.push({ key: `p${p.id}`, group: "Parties", href: `/parties?${p.gstin ? `gstin=${encodeURIComponent(p.gstin)}` : `q=${encodeURIComponent(p.name)}`}`, icon: Building2, title: p.name, sub: `${p.type === "customer" ? "Customer" : "Supplier"} · ${p.gstin ?? "No GSTIN"}` });
  for (const p of r.payments) rows.push({ key: `y${p.id}`, group: "Payments", href: p.invoiceId ? `/passport/${p.invoiceId}` : "/payments", icon: p.direction === "IN" ? ArrowDownLeft : ArrowUpRight, title: `${p.direction === "IN" ? "Received" : "Paid"} ${inr(BigInt(p.amountPaise))}`, sub: `${p.method.toLowerCase().replaceAll("_", " ")}${p.date ? ` · ${shortDate(p.date)}` : ""}` });
  for (const p of r.products) rows.push({ key: `r${p.id}`, group: "Products", href: `/products?q=${encodeURIComponent(p.name)}`, icon: Box, title: p.name, sub: p.hsn ? `HSN ${p.hsn} · GST ${p.gstRateBp / 100}%` : "No HSN code yet" });
  for (const h of r.hsn) rows.push({ key: `h${h.code}`, group: "HSN codes", href: `/products?hsn=${encodeURIComponent(h.code)}`, icon: Hash, title: h.code, sub: h.description });
  for (const p of r.places) rows.push({ key: `l${p.href}`, group: "Go to", href: p.href, icon: CornerDownLeft, title: p.label, sub: p.hint });
  return rows;
}

export function SearchEverywhere() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); setOpen(true); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen(true); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Search everywhere (press /)"
        className="flex h-11 min-w-11 items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--surface-0)] px-3 text-[var(--muted)] hover:border-[var(--line-strong)] sm:h-10 md:w-72 lg:w-80">
        <Search size={18} strokeWidth={1.75} aria-hidden className="shrink-0" />
        <span className="hidden flex-1 truncate text-left text-[0.875rem] md:inline">Search bills, parties, HSN…</span>
        <kbd className="hidden rounded border border-[var(--line)] px-1.5 text-[0.75rem] font-medium md:inline">/</kbd>
      </button>
      {open && <SearchDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [res, setRes] = useState<SearchResult | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const rows = useMemo(() => rowsOf(res), [res]);

  useEffect(() => { input.current?.focus(); const prev = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = prev; }; }, []);
  useEffect(() => {
    const text = q.trim();
    if (!text) { setRes(null); setState("idle"); return; }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setState("loading");
      try {
        const r = await fetch(`/api/search?q=${encodeURIComponent(text)}`, { signal: ctl.signal, headers: { accept: "application/json" } });
        if (!r.ok) throw new Error(String(r.status));
        setRes((await r.json()) as SearchResult); setActive(0); setState("idle");
      } catch (e) { if ((e as Error).name !== "AbortError") setState("error"); }
    }, 160);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q]);

  const go = (r: Row | undefined) => { if (!r) return; onClose(); router.push(r.href); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, rows.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); go(rows[active]); }
  };
  useEffect(() => { document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, listId]);

  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--scrim)] p-0 sm:p-6 sm:pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Search everywhere" className="al-enter flex h-full w-full flex-col overflow-hidden bg-[var(--surface-0)] shadow-[var(--shadow-float)] sm:h-auto sm:max-h-[70vh] sm:max-w-[640px] sm:rounded-[20px] sm:border sm:border-[var(--line)]">
        <div className="flex items-center gap-2 border-b border-[var(--line)] px-4">
          <Search size={20} strokeWidth={1.75} className="shrink-0 text-[var(--muted)]" aria-hidden />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} maxLength={80} placeholder="Bill number, party, amount, HSN or a page"
            role="combobox" aria-expanded={rows.length > 0} aria-controls={listId} aria-activedescendant={rows.length ? `${listId}-${active}` : undefined} aria-autocomplete="list"
            className="h-14 min-h-14 flex-1 border-0 bg-transparent px-0 text-[1rem] shadow-none outline-none focus-visible:shadow-none focus-visible:outline-none" />
          <button type="button" onClick={onClose} className="grid h-11 w-11 place-items-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-1)]" aria-label="Close search"><X size={20} aria-hidden /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-2" aria-live="polite">
          {!q.trim() && <p className="px-3 py-6 text-center text-[0.875rem] text-[var(--muted)]">Try a bill number, a party&apos;s name, an amount like 1,18,000, or an item like &ldquo;shoes&rdquo;.</p>}
          {state === "error" && <p className="px-3 py-6 text-center text-[0.875rem] text-[var(--danger)]">Search didn&apos;t work just now. Try again.</p>}
          {q.trim() && state !== "error" && res && rows.length === 0 && <p className="px-3 py-6 text-center text-[0.875rem] text-[var(--muted)]">Nothing found for &ldquo;{res.q}&rdquo;.</p>}
          <ul id={listId} role="listbox" aria-label="Results" className={cn(state === "loading" && "opacity-70")}>
            {rows.map((r, i) => {
              const head = r.group !== lastGroup ? r.group : null; lastGroup = r.group;
              const I = r.icon;
              return (
                <li key={r.key} role="presentation">
                  {head && <p className="px-3 pb-1 pt-3 text-[0.75rem] font-semibold uppercase tracking-wide text-[var(--muted)]">{head}</p>}
                  <a id={`${listId}-${i}`} role="option" aria-selected={i === active} href={r.href} onMouseMove={() => setActive(i)} onClick={(e) => { e.preventDefault(); go(r); }}
                    className={cn("flex min-h-14 items-center gap-3 rounded-xl px-3 py-2", i === active ? "bg-[var(--brand-soft)]" : "hover:bg-[var(--surface-1)]")}>
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[var(--surface-1)] text-[var(--ink-2)]" aria-hidden><I size={18} strokeWidth={1.75} /></span>
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{r.title}</span><span className="block truncate text-[0.8125rem] text-[var(--muted)]">{r.sub}</span></span>
                    {r.right && <span className="flex shrink-0 flex-col items-end gap-1 text-right">{r.right}</span>}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
        <p className="hidden border-t border-[var(--line)] px-4 py-2 text-[0.75rem] text-[var(--muted)] sm:block">↑ ↓ to move · Enter to open · Esc to close</p>
      </div>
    </div>
  );
}
