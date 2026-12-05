"use client";
import { useState, useTransition } from "react";
import { Copy, Link2, Send } from "lucide-react";
import { createBillLinkAction, revokeBillLinkAction } from "@/server/billing/actions";
import { shortDate } from "@/lib/format";

/**
 * Seller: send the bill to the buyer as a link (Phase 3). The buyer needs no account. The full address is shown only
 * right after it is made (only its fingerprint is stored), so copy or send it then; make another one any time.
 */
type L = { id: string; createdAt: string; expiresAt: string; revokedAt: string | null; firstViewedAt: string | null; viewCount: number; response: string | null; responseNote: string | null; respondedAt: string | null };

export function BillLinkCard({ invoiceId, number, seller, totalText, buyerPhone, links, canWrite }: { invoiceId: string; number: string; seller: string; totalText: string; buyerPhone: string | null; links: L[]; canWrite: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();
  const make = () => start(async () => { setMsg(null); const r = await createBillLinkAction(invoiceId); if (r.ok) setUrl(r.url); else setMsg(r.message); });
  const text = url ? `Bill ${number} from ${seller}: ${totalText}. See it and tell us if it's right: ${url}` : "";
  const wa = url ? `https://wa.me/${buyerPhone ?? ""}?text=${encodeURIComponent(text)}` : "#";
  const now = Date.now();
  const live = links.filter((l) => !l.revokedAt && new Date(l.expiresAt).getTime() > now);

  return (
    <section id="bill-link" aria-labelledby="link-h" className="scroll-mt-24 rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6">
      <h2 id="link-h" className="flex items-center gap-2 text-[1.125rem] font-semibold"><Link2 size={18} aria-hidden />Send to the buyer</h2>
      <p className="mb-3 text-[0.8125rem] text-[var(--muted)]">A link they can open on any phone, no account needed. They can say it&apos;s right or that something&apos;s wrong; nothing in your books changes either way.</p>
      {url ? (
        <div className="space-y-3">
          <p className="break-all rounded-lg border border-[var(--line)] bg-[var(--surface-1)] p-3 font-mono text-[0.8125rem]">{url}</p>
          <div className="flex flex-wrap gap-2">
            <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--brand)] px-4 font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)]"><Send size={16} aria-hidden />Send on WhatsApp</a>
            <button type="button" onClick={() => navigator.clipboard?.writeText(url).then(() => setCopied(true))} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line-strong)] px-4 font-medium hover:border-[var(--brand)]"><Copy size={16} aria-hidden />{copied ? "Copied" : "Copy link"}</button>
          </div>
          <p className="text-[0.75rem] text-[var(--muted)]">Copy or send it now: for safety the full link is not shown again. You can always make a new one.</p>
        </div>
      ) : canWrite ? (
        <button type="button" onClick={make} disabled={pending} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--brand)] px-4 font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60"><Link2 size={16} aria-hidden />{pending ? "Making the link…" : live.length ? "Make a new link" : "Make a link"}</button>
      ) : <p className="text-[0.875rem] text-[var(--muted)]">Your role cannot send bills.</p>}
      {msg && <p role="alert" className="mt-2 text-[0.875rem] text-[var(--danger)]">{msg}</p>}
      {links.length > 0 && (
        <ul className="mt-4 divide-y divide-[var(--line)] border-t border-[var(--line)] text-[0.875rem]">
          {links.map((l) => {
            const gone = !!l.revokedAt || new Date(l.expiresAt).getTime() <= now;
            return (
              <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span className="min-w-0">
                  <span className="font-medium">Link made {shortDate(l.createdAt)}</span>
                  <span className="block text-[0.8125rem] text-[var(--muted)]">
                    {l.response === "ACCEPTED" ? `Buyer said it's right on ${shortDate(l.respondedAt!)}` : l.response === "PROBLEM" ? `Buyer says something's wrong (${shortDate(l.respondedAt!)}): “${l.responseNote}”` : l.firstViewedAt ? `Opened ${l.viewCount} time${l.viewCount === 1 ? "" : "s"}, first on ${shortDate(l.firstViewedAt)}` : "Not opened yet"}
                    {l.revokedAt ? " · turned off" : gone ? " · expired" : ` · open until ${shortDate(l.expiresAt)}`}
                  </span>
                </span>
                {canWrite && !gone && <button type="button" disabled={pending} onClick={() => start(async () => { const r = await revokeBillLinkAction(l.id, invoiceId); setMsg(r.ok ? null : r.message); })} className="inline-flex min-h-11 items-center px-2 text-[0.8125rem] font-medium text-[var(--danger)] sm:min-h-9">Turn off</button>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
