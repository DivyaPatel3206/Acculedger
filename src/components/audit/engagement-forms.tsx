"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { grantEngagementAction, revokeEngagementAction } from "@/server/audit/engagement-actions";

const input = "w-full rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-sm";
export function GrantEngagementForm({ scopes }: { scopes: string[] }) {
  const r = useRouter();
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const y = new Date().getUTCFullYear();
  const [f, setF] = useState({ email: "", periodStart: `${y}-04-01`, periodEnd: `${y + 1}-03-31`, scopes: ["sales", "purchases", "ledger", "gst", "documents", "risk", "audit_log"] });
  const toggle = (s: string) => setF({ ...f, scopes: f.scopes.includes(s) ? f.scopes.filter((x) => x !== s) : [...f.scopes, s] });
  return (
    <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
      <label className="text-xs sm:col-span-3">Auditor email (account must have the auditor persona)<input className={input} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
      <label className="text-xs">Period start<input type="date" className={input} value={f.periodStart} onChange={(e) => setF({ ...f, periodStart: e.target.value })} /></label>
      <label className="text-xs">Period end<input type="date" className={input} value={f.periodEnd} onChange={(e) => setF({ ...f, periodEnd: e.target.value })} /></label>
      <fieldset className="sm:col-span-3"><legend className="text-xs">Scopes (read-only; “risk” also allows recording investigation work)</legend>
        <div className="flex flex-wrap gap-3">{scopes.map((s) => <label key={s} className="flex items-center gap-1 text-xs"><input type="checkbox" checked={f.scopes.includes(s)} onChange={() => toggle(s)} />{s}</label>)}</div>
      </fieldset>
      <div className="sm:col-span-3"><Button type="button" disabled={busy} onClick={() => start(async () => { const x = await grantEngagementAction(f); setMsg({ ok: x.ok, text: x.message ?? "" }); if (x.ok) r.refresh(); })}>Grant engagement</Button>
        {msg && <p role="status" className={`text-sm ${msg.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}`}>{msg.text}</p>}</div>
    </div>
  );
}
export function RevokeEngagementButton({ id }: { id: string }) {
  const r = useRouter();
  const [busy, start] = useTransition();
  return <Button type="button" variant="ghost" disabled={busy} onClick={() => start(async () => { const x = await revokeEngagementAction(id); if (x.ok) r.refresh(); })}>Revoke</Button>;
}
