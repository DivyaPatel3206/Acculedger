"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { commentAction, explainAction, runScanAction, saveRuleAction, sealBatchAction, statusAction, verifyChainAction } from "@/server/audit/actions";

type Res = { ok: boolean; message?: string };
function useAct() {
  const r = useRouter();
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (f: () => Promise<Res>) => start(async () => { const x = await f(); setMsg({ ok: x.ok, text: x.message ?? (x.ok ? "Done." : "Failed.") }); if (x.ok) r.refresh(); });
  return { busy, msg, run };
}
const Status = ({ m }: { m: { ok: boolean; text: string } | null }) => (m ? <p role="status" className={`text-sm ${m.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}`}>{m.text}</p> : null);
const input = "w-full rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-sm";

export function ScanButton() {
  const a = useAct();
  return <div className="space-y-1"><Button type="button" disabled={a.busy} onClick={() => a.run(runScanAction)}>{a.busy ? "Scanning…" : "Run rule scan"}</Button><Status m={a.msg} /></div>;
}
export function VerifyChainButton() {
  const a = useAct();
  return <div className="space-y-1"><Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(verifyChainAction)}>{a.busy ? "Verifying…" : "Verify audit chain"}</Button><Status m={a.msg} /></div>;
}
export function SealBatchButton() {
  const a = useAct();
  return <div className="space-y-1"><Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(sealBatchAction)}>{a.busy ? "Sealing…" : "Seal Merkle batch"}</Button><Status m={a.msg} /></div>;
}
export function ExplainButton({ alertId, configured }: { alertId: string; configured: boolean }) {
  const a = useAct();
  if (!configured) return <p className="text-xs text-[var(--muted)]">AI explanation unavailable: no model configured (RAG_PROVIDER / RAG_GENERATION_MODEL).</p>;
  return <div className="space-y-1"><Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => explainAction(alertId))}>{a.busy ? "Asking the model…" : "Generate AI explanation (advisory)"}</Button><Status m={a.msg} /></div>;
}
export function InvestigationForm({ alertId, status }: { alertId: string; status: string }) {
  const a = useAct();
  const [note, setNote] = useState(""), [code, setCode] = useState("CORRECTED"), [comment, setComment] = useState("");
  const closed = status === "RESOLVED" || status === "DISMISSED";
  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-1">
        <label htmlFor="cm" className="font-medium">Add a comment</label>
        <textarea id="cm" rows={2} maxLength={4000} className={input} value={comment} onChange={(e) => setComment(e.target.value)} />
        <Button type="button" variant="ghost" disabled={a.busy || comment.trim().length < 2} onClick={() => a.run(async () => { const r = await commentAction(alertId, comment); if (r.ok) setComment(""); return r; })}>Post comment</Button>
      </div>
      {!closed ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {status !== "INVESTIGATING" && <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => statusAction(alertId, { to: "INVESTIGATING", note: "", assignToMe: true }))}>Start investigating (assign to me)</Button>}
            {status !== "ACKNOWLEDGED" && <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => statusAction(alertId, { to: "ACKNOWLEDGED", note: "" }))}>Acknowledge</Button>}
          </div>
          <fieldset className="space-y-2 rounded border border-[var(--line)] p-3">
            <legend className="px-1 font-medium">Close with a resolution</legend>
            <label className="block text-xs">Resolution<select className={input} value={code} onChange={(e) => setCode(e.target.value)}>
              <option value="CORRECTED">Corrected in the records</option><option value="EXPLAINED_BENIGN">Explained — legitimate</option><option value="CONFIRMED_ISSUE">Issue confirmed (escalated)</option>
              <option value="FALSE_POSITIVE">False positive</option><option value="DUPLICATE_ALERT">Duplicate alert</option><option value="OTHER">Other</option></select></label>
            <label className="block text-xs">Resolution note (who checked what, which evidence) — at least 10 characters<textarea rows={3} maxLength={4000} className={input} value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={a.busy || note.trim().length < 10} onClick={() => a.run(() => statusAction(alertId, { to: "RESOLVED", note, resolutionCode: code }))}>Resolve</Button>
              <Button type="button" variant="ghost" disabled={a.busy || note.trim().length < 10 || !["FALSE_POSITIVE", "DUPLICATE_ALERT", "EXPLAINED_BENIGN"].includes(code)} onClick={() => a.run(() => statusAction(alertId, { to: "DISMISSED", note, resolutionCode: code }))}>Dismiss</Button>
            </div>
          </fieldset>
        </div>
      ) : (
        <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => statusAction(alertId, { to: "OPEN", note: "Reopened" }))}>Reopen</Button>
      )}
      <Status m={a.msg} />
    </div>
  );
}
export function RuleSettingRow({ rule, setting }: { rule: { id: string; title: string; defaultSeverity: string; params: Record<string, number> }; setting: { enabled: boolean; severity: string | null; params: Record<string, number> } | null }) {
  const a = useAct();
  const [enabled, setEnabled] = useState(setting?.enabled ?? true), [sev, setSev] = useState(setting?.severity ?? ""), [params, setParams] = useState<Record<string, number>>({ ...rule.params, ...(setting?.params ?? {}) });
  return (
    <tr className="border-b border-[var(--line)] align-top text-sm last:border-0">
      <td className="px-3 py-2"><label className="flex items-center gap-1"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /><span className="font-mono text-xs">{rule.id}</span></label><p className="text-xs text-[var(--muted)]">{rule.title}</p></td>
      <td className="px-3 py-2"><select aria-label={`Severity for ${rule.id}`} className="rounded border border-[var(--line)] px-1 text-xs" value={sev} onChange={(e) => setSev(e.target.value)}><option value="">Default ({rule.defaultSeverity.toLowerCase()})</option>{["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"].map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}</select></td>
      <td className="px-3 py-2">{Object.keys(rule.params).length === 0 ? <span className="text-xs text-[var(--muted)]">—</span> : Object.keys(rule.params).map((k) => <label key={k} className="mr-2 inline-block text-xs">{k} <input type="number" min={0} className="w-20 rounded border border-[var(--line)] px-1" value={params[k]} onChange={(e) => setParams({ ...params, [k]: Number(e.target.value) })} /></label>)}</td>
      <td className="px-3 py-2"><Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => saveRuleAction(rule.id, { enabled, severity: sev || null, params }))}>Save</Button><Status m={a.msg} /></td>
    </tr>
  );
}
