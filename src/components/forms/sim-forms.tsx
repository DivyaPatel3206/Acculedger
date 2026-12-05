"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { parseMoneyToPaise } from "@/server/extraction/parse-utils";
import { closeListingAction, commitAction, createFundingAction, createListingAction, mockKybAction, publishListingAction, rateSupplierAction, reviewFundingAction, submitFundingAction } from "@/server/funding/actions";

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
const toPaise = (s: string) => { const p = parseMoneyToPaise(s); return p == null ? "" : String(p); };

export function RateButton({ supplierId }: { supplierId: string }) {
  const a = useAct();
  return <span><Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => rateSupplierAction(supplierId))}>Recalculate</Button><Status m={a.msg} /></span>;
}
export function FundingForm() {
  const a = useAct();
  const [f, setF] = useState({ title: "", amount: "", purpose: "" });
  return (
    <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
      <label className="text-xs">Title<input className={input} value={f.title} maxLength={120} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label className="text-xs">Amount (₹, simulated)<input className={input} inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
      <label className="text-xs sm:col-span-2">Purpose<textarea className={input} rows={2} maxLength={2000} value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })} /></label>
      <div className="sm:col-span-2"><Button type="button" disabled={a.busy} onClick={() => a.run(() => { const p = toPaise(f.amount); return p ? createFundingAction({ title: f.title, amountPaise: p, purpose: f.purpose }) : Promise.resolve({ ok: false, message: "Enter an amount." }); })}>Save draft</Button><Status m={a.msg} /></div>
    </div>
  );
}
export function FundingRowActions({ id, status, canReview }: { id: string; status: string; canReview: boolean }) {
  const a = useAct();
  const [note, setNote] = useState("");
  return (
    <div className="space-y-1">
      {status === "DRAFT" && <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => submitFundingAction(id))}>Send for simulated review</Button>}
      {status === "SUBMITTED" && canReview && (
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="Review note" className="rounded border border-[var(--line)] px-2 py-1 text-xs" placeholder="Review note (≥ 10 chars)" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => reviewFundingAction(id, "SIM_APPROVED", note))}>Simulated approve</Button>
          <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => reviewFundingAction(id, "SIM_REJECTED", note))}>Simulated reject</Button>
        </div>
      )}
      <Status m={a.msg} />
    </div>
  );
}
export function ListingForm() {
  const a = useAct();
  const [f, setF] = useState({ title: "", description: "", target: "", min: "1000", risk: "SIMULATION ONLY. This is not an offer of securities, a loan or a deposit. No money is collected. Any real investment could lose all its value; no return, liquidity or exit is promised.", closesOn: "" });
  return (
    <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
      <label className="text-xs">Title<input className={input} maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label className="text-xs">Closes on<input type="date" className={input} value={f.closesOn} onChange={(e) => setF({ ...f, closesOn: e.target.value })} /></label>
      <label className="text-xs">Target (₹, simulated)<input className={input} inputMode="decimal" value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} /></label>
      <label className="text-xs">Minimum commitment (₹)<input className={input} inputMode="decimal" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} /></label>
      <label className="text-xs sm:col-span-2">Description (no promised returns)<textarea className={input} rows={3} maxLength={4000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label className="text-xs sm:col-span-2">Risk disclosure (required, ≥ 80 characters)<textarea className={input} rows={3} maxLength={4000} value={f.risk} onChange={(e) => setF({ ...f, risk: e.target.value })} /></label>
      <div className="sm:col-span-2"><Button type="button" disabled={a.busy} onClick={() => a.run(() => { const t = toPaise(f.target), m = toPaise(f.min); return t && m ? createListingAction({ title: f.title, description: f.description, targetPaise: t, minCommitmentPaise: m, riskDisclosure: f.risk, closesOn: f.closesOn }) : Promise.resolve({ ok: false, message: "Enter target and minimum amounts." }); })}>Save draft listing</Button><Status m={a.msg} /></div>
    </div>
  );
}
export function OwnListingActions({ id, kyb, published, status }: { id: string; kyb: string; published: boolean; status: string }) {
  const a = useAct();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!published && <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => mockKybAction(id))}>Run MOCK KYB</Button>}
      {!published && kyb === "MOCK_PASSED" && <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => publishListingAction(id))}>Publish (simulated)</Button>}
      {status !== "CLOSED" && status !== "CANCELLED" && <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => closeListingAction(id))}>Close</Button>}
      <Status m={a.msg} />
    </div>
  );
}
export function CommitForm({ opportunityId, disclosure }: { opportunityId: string; disclosure: string }) {
  const a = useAct();
  const [amount, setAmount] = useState(""), [ack, setAck] = useState(false);
  const [key] = useState(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k${Date.now()}${Math.random()}`));
  return (
    <div className="space-y-2 text-sm">
      <details className="text-xs"><summary className="cursor-pointer font-medium">Risk disclosure (read before committing)</summary><p className="mt-1 whitespace-pre-wrap">{disclosure}</p></details>
      <label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I understand this is a simulation: no money moves, nothing is purchased, and no return is promised.</label>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => commitAction({ opportunityId, kind: "INTEREST", amountPaise: "", riskAcknowledged: ack, idempotencyKey: `${key}-i` }))}>Register interest</Button>
        <input aria-label="Simulated commitment amount in rupees" className="w-32 rounded border border-[var(--line)] px-2 py-1 text-xs" placeholder="₹ amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <Button type="button" disabled={a.busy || !ack} onClick={() => a.run(() => { const p = toPaise(amount); return p ? commitAction({ opportunityId, kind: "COMMITMENT", amountPaise: p, riskAcknowledged: ack, idempotencyKey: `${key}-c` }) : Promise.resolve({ ok: false, message: "Enter an amount." }); })}>Simulate commitment</Button>
      </div>
      <Status m={a.msg} />
    </div>
  );
}
