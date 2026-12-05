"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { inr } from "@/lib/format";
import {
  acceptMatchAction, candidatesAction, connectBankAction, disconnectBankAction, ignoreLineAction, importStatementAction, syncBankAction, unlinkReconciledAction, saveAutomationSettingsAction, uploadDraftToGspAction,
} from "@/server/automation/actions";
import { applyRememberedHsnAction } from "@/server/hsn/actions";

const input = "w-full rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-sm";
type Res = { ok: boolean; message?: string };
function useAct() {
  const r = useRouter();
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (f: () => Promise<Res>) => start(async () => { const x = await f(); setMsg({ ok: x.ok, text: x.message ?? (x.ok ? "Done." : "Failed.") }); if (x.ok) r.refresh(); });
  return { busy, msg, run };
}
const Status = ({ m }: { m: { ok: boolean; text: string } | null }) => (m ? <p role="status" className={`text-sm ${m.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}`}>{m.text}</p> : null);

export function AutomationSettingsForm({ initial, canEdit, inboxAddress, inboxAvailable }: {
  initial: { autoConfirmEnabled: boolean; maxRupees: number; minConfidencePct: number; inboxEnabled: boolean; autoAcceptShared: boolean; acceptMaxRupees: number; acceptMinHistory: number };
  canEdit: boolean; inboxAddress: string | null; inboxAvailable: boolean;
}) {
  const a = useAct();
  const [s, setS] = useState(initial);
  const save = (regenerateInbox = false) => a.run(() => saveAutomationSettingsAction({ autoConfirmEnabled: s.autoConfirmEnabled, autoConfirmMaxRupees: s.maxRupees, autoConfirmMinConfidencePct: s.minConfidencePct, inboxEnabled: s.inboxEnabled, autoAcceptShared: s.autoAcceptShared, autoAcceptMaxRupees: s.acceptMaxRupees, autoAcceptMinHistory: s.acceptMinHistory, regenerateInbox }));
  return (
    <div className="grid max-w-xl gap-3 text-sm">
      <fieldset className="grid gap-2" disabled={!canEdit || a.busy}>
        <legend className="font-medium">Confirm uploaded bills automatically</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={s.autoConfirmEnabled} onChange={(e) => setS({ ...s, autoConfirmEnabled: e.target.checked })} />Confirm a bill without review when every rule passes</label>
        <p className="text-xs text-[var(--muted)]">Rules: your GSTIN is on the bill; a person has confirmed an earlier bill with the same party; no problems or warnings were found; the reading confidence and the total are within the limits below. Everything else waits for a person.</p>
        <div className="grid grid-cols-2 gap-2">
          <label>Largest total (₹)<input type="number" min={0} step={1000} className={input} value={s.maxRupees} onChange={(e) => setS({ ...s, maxRupees: Math.max(0, Math.floor(Number(e.target.value))) })} /></label>
          <label>Minimum reading confidence (%)<input type="number" min={50} max={100} className={input} value={s.minConfidencePct} onChange={(e) => setS({ ...s, minConfidencePct: Math.min(100, Math.max(50, Math.floor(Number(e.target.value)))) })} /></label>
        </div>
      </fieldset>
      <fieldset className="grid gap-2" disabled={!canEdit || a.busy}>
        <legend className="font-medium">Accept invoices shared by trusted suppliers</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={s.autoAcceptShared} onChange={(e) => setS({ ...s, autoAcceptShared: e.target.checked })} />Accept automatically (checked once a day)</label>
        <div className="grid grid-cols-2 gap-2">
          <label>Largest total (₹)<input type="number" min={0} step={1000} className={input} value={s.acceptMaxRupees} onChange={(e) => setS({ ...s, acceptMaxRupees: Math.max(0, Math.floor(Number(e.target.value))) })} /></label>
          <label>Earlier accepted invoices needed<input type="number" min={1} max={100} className={input} value={s.acceptMinHistory} onChange={(e) => setS({ ...s, acceptMinHistory: Math.min(100, Math.max(1, Math.floor(Number(e.target.value)))) })} /></label>
        </div>
        <p className="text-xs text-[var(--muted)]">Only suppliers with that many accepted invoices and no dispute in the last 180 days. Acceptances are recorded in your name.</p>
      </fieldset>
      <fieldset className="grid gap-2" disabled={!canEdit || a.busy || !inboxAvailable}>
        <legend className="font-medium">Bills by email</legend>
        {!inboxAvailable && <p className="text-xs text-[var(--muted)]">Not set up on this server (INBOUND_EMAIL_PROVIDER and INBOUND_EMAIL_DOMAIN). Upload bills from “Upload bill” instead.</p>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={s.inboxEnabled} onChange={(e) => setS({ ...s, inboxEnabled: e.target.checked })} />Accept PDF or photo bills sent to this business’s private address</label>
        {inboxAddress && initial.inboxEnabled && (
          <p className="break-all rounded border border-[var(--line)] bg-[var(--surface)] p-2 font-mono text-xs">{inboxAddress}</p>
        )}
        <p className="text-xs text-[var(--muted)]">Emailed bills are uploaded and read with your permissions, then follow the rules above. Anyone who knows the address can send to it, so share it only with suppliers; make a new one if it leaks.</p>
      </fieldset>
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button disabled={a.busy} onClick={() => save()}>Save</Button>
          {initial.inboxEnabled && <Button variant="ghost" disabled={a.busy} onClick={() => save(true)}>Make a new address</Button>}
        </div>
      ) : <p className="text-xs text-[var(--muted)]">Only the Owner can change these settings.</p>}
      <Status m={a.msg} />
    </div>
  );
}

export function StatementUpload() {
  const a = useAct();
  const ref = useRef<HTMLFormElement>(null);
  return (
    <div className="grid gap-2 text-sm">
      <form ref={ref} className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); a.run(async () => { const r = await importStatementAction(fd); if (r.ok) ref.current?.reset(); return r; }); }}>
        <label className="grid">Statement CSV<input name="file" type="file" accept=".csv,text/csv" required className="mt-1 min-h-11 text-[0.8125rem]" /></label>
        <label className="grid">Account name (optional)<input name="accountLabel" maxLength={80} className={input} placeholder="e.g. HDFC current" /></label>
        <Button type="submit" disabled={a.busy}>{a.busy ? "Importing…" : "Import"}</Button>
      </form>
      <Status m={a.msg} />
    </div>
  );
}

type Line = { id: string; txnDate: string; description: string; reference: string | null; amountPaise: number; status: string; matchScore: number | null; matchReason: string | null; suggestion: { id: string; number: string; party: string | null; openPaise: number } | null };
export function StatementLineRow({ line, canWrite }: { line: Line; canWrite: boolean }) {
  const a = useAct();
  const [picking, setPicking] = useState<{ id: string; number: string; counterparty: string | null; openPaise: number }[] | null>(null);
  const [pick, setPick] = useState("");
  const loadCandidates = () => a.run(async () => { const r = await candidatesAction(line.id); setPicking(r.items); return r.ok ? { ok: true, message: r.items.length ? "Pick the invoice." : "No open invoice is large enough for this amount." } : r; });
  return (
    <tr className="border-t border-[var(--line)] align-top">
      <td className="py-1 whitespace-nowrap">{line.txnDate}</td>
      <td className="max-w-[18rem]"><div className="truncate" title={line.description}>{line.description}</div>{line.reference && <div className="text-[var(--muted)]">{line.reference}</div>}</td>
      <td className={`whitespace-nowrap text-right ${line.amountPaise > 0 ? "text-[var(--ok-ink)]" : ""}`}>{line.amountPaise > 0 ? "+" : "−"}{inr(Math.abs(line.amountPaise))}</td>
      <td>
        {line.suggestion ? (
          <div><span className="font-medium">{line.suggestion.number}</span> · {line.suggestion.party ?? "—"} · due {inr(line.suggestion.openPaise)}
            <div className="text-[var(--muted)]">{Math.round((line.matchScore ?? 0) * 100)}% · {line.matchReason}</div></div>
        ) : <span className="text-[var(--muted)]">No confident match</span>}
        {picking && picking.length > 0 && (
          <select className={`${input} mt-1`} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Invoice">
            <option value="">Choose an invoice…</option>
            {picking.map((c) => <option key={c.id} value={c.id}>{c.number} · {c.counterparty ?? "—"} · due {inr(c.openPaise)}</option>)}
          </select>
        )}
        <Status m={a.msg} />
      </td>
      <td className="whitespace-nowrap">
        {canWrite && (
          <div className="flex flex-wrap gap-1">
            {line.suggestion && !pick && <Button disabled={a.busy} onClick={() => a.run(() => acceptMatchAction(line.id))}>Accept</Button>}
            {pick && <Button disabled={a.busy} onClick={() => a.run(() => acceptMatchAction(line.id, pick))}>Record</Button>}
            {!picking && <Button variant="ghost" disabled={a.busy} onClick={loadCandidates}>{line.suggestion ? "Other invoice" : "Pick invoice"}</Button>}
            <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => ignoreLineAction(line.id))}>Not an invoice</Button>
          </div>
        )}
      </td>
    </tr>
  );
}

export function ApplyRememberedHsn({ items }: { items: { productId: string; name: string; code: string }[] }) {
  const a = useAct();
  return (
    <div className="grid gap-2 text-sm">
      <p>{items.length} product{items.length === 1 ? " has" : "s have"} the same name as a product whose code you already chose:</p>
      <ul className="list-disc pl-5 text-xs">{items.slice(0, 8).map((i) => <li key={i.productId}>{i.name} → {i.code}</li>)}{items.length > 8 && <li>and {items.length - 8} more</li>}</ul>
      <div><Button disabled={a.busy} onClick={() => a.run(async () => { const r = await applyRememberedHsnAction(); return r.ok ? { ok: true, message: r.message } : { ok: false, message: (r as { message?: string }).message }; })}>Use the same codes</Button></div>
      <Status m={a.msg} />
    </div>
  );
}

export function GspMockUpload({ period }: { period: string }) {
  const a = useAct();
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-[var(--muted)]">Mock GSP (development):</span>
      <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => uploadDraftToGspAction(period, "GSTR1"))}>Test-upload GSTR-1 draft</Button>
      <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => uploadDraftToGspAction(period, "GSTR3B"))}>Test-upload GSTR-3B draft</Button>
      <Status m={a.msg} />
    </div>
  );
}

type Conn = { id: string; provider: string; status: string; maskedAccount: string | null; accountLabel: string | null; lastSyncAt: string | null; lastError: string | null; waiting: boolean };
export function BankConnections({ connections, canConnect, canSync, available, isMock }: { connections: Conn[]; canConnect: boolean; canSync: boolean; available: boolean; isMock: boolean }) {
  const a = useAct();
  const [f, setF] = useState({ mobile: "", label: "" });
  const [approval, setApproval] = useState<string | null>(null);
  const statusText: Record<string, string> = { PENDING: "waiting for your approval", ACTIVE: "connected", PAUSED: "paused in the Account Aggregator", EXPIRED: "consent expired", REJECTED: "request rejected", FAILED: "failed" };
  return (
    <div className="grid gap-3 text-sm">
      {connections.length === 0 && <p className="text-[var(--muted)]">No bank account connected yet.</p>}
      {connections.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--line)] p-2">
          <div>
            <b>{c.accountLabel ?? "Bank account"}</b> {c.maskedAccount && <span className="tabular-nums text-[var(--muted)]">{c.maskedAccount}</span>}
            <span className={`ml-2 pill ${c.status === "ACTIVE" ? "text-[var(--ok-ink)]" : "text-[var(--warn-ink)]"}`}>{statusText[c.status] ?? c.status.toLowerCase()}</span>
            {c.provider === "mock" && <span className="ml-2 pill text-[var(--warn-ink)]">MOCK bank, sample data</span>}
            <div className="text-xs text-[var(--muted)]">{c.lastSyncAt ? `Last synced ${new Date(c.lastSyncAt).toLocaleString("en-IN")}` : "Not synced yet"}{c.waiting ? " · waiting for the bank" : ""} · syncs every day automatically</div>
            {c.lastError && <div className="text-xs text-[var(--warn-ink)]">{c.lastError}</div>}
          </div>
          <div className="flex gap-1">
            {canSync && <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => syncBankAction(c.id))}>Sync now</Button>}
            {canConnect && <Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => disconnectBankAction(c.id))}>Disconnect</Button>}
          </div>
        </div>
      ))}
      {canConnect && available && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); a.run(async () => { const r = await connectBankAction({ mobile: f.mobile, accountLabel: f.label }); if (r.ok && "approvalUrl" in r && r.approvalUrl) setApproval(r.approvalUrl); return r; }); }}>
          <label className="grid">Mobile number registered with the bank<input required inputMode="numeric" maxLength={14} className={input} value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} placeholder="98765 43210" /></label>
          <label className="grid">Name for this account (optional)<input maxLength={80} className={input} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="e.g. HDFC current" /></label>
          <Button type="submit" disabled={a.busy}>{isMock ? "Connect mock bank" : "Connect bank account"}</Button>
        </form>
      )}
      {approval && <p>Next: <a className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={approval} target="_blank" rel="noopener noreferrer">open the Account Aggregator to approve</a> (OTP, choose the account). Then click Sync now.</p>}
      {!available && <p className="text-xs text-[var(--muted)]">Direct bank connection is not set up on this server (ACCOUNT_AGGREGATOR_PROVIDER). You can still import a CSV below.</p>}
      <p className="text-xs text-[var(--muted)]">Read-only: through India&apos;s Account Aggregator system the bank shares statement entries with your consent. AccuLedger cannot move money. Your mobile number is used for the request and not stored.</p>
      <Status m={a.msg} />
    </div>
  );
}

export function UnlinkButton({ lineId }: { lineId: string }) {
  const a = useAct();
  return <span className="inline-flex items-center gap-1"><Button variant="ghost" disabled={a.busy} onClick={() => a.run(() => unlinkReconciledAction(lineId))}>Not the same</Button><Status m={a.msg} /></span>;
}
