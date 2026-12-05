"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { parseMoneyToPaise } from "@/server/extraction/parse-utils";
import { ACTION_LABELS, CATEGORIES, type CaseAction, type Category } from "@/server/sync/dispute-rules";
import { acceptAction, caseAction, disputeAction, linkAndShareAction, markReadAction, previewLinkAction, recordPaymentAction, reversePaymentAction, shareAction } from "@/server/sync/actions";

type Msg = { ok: boolean; text: string } | null;
const input = "w-full rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-sm";
function Status({ m }: { m: Msg }) {
  return m ? <p role="status" className={`text-sm ${m.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}`}>{m.text}</p> : null;
}
function useAct() {
  const r = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<Msg>(null);
  const run = (f: () => Promise<{ ok: boolean; message?: string }>) => start(async () => {
    const x = await f();
    setMsg({ ok: x.ok, text: x.message ?? (x.ok ? "Done." : "Failed.") });
    if (x.ok) r.refresh();
  });
  return { pending, msg, run, setMsg };
}

/** Seller: share an issued invoice; if it needs an explicit link, show the exact-GSTIN match and ask to confirm it. */
export function ShareButton({ invoiceId, canLink }: { invoiceId: string; canLink: boolean }) {
  const a = useAct();
  const [match, setMatch] = useState<{ orgId: string; legalName: string; gstin: string; verificationState: string } | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      {!match && (
        <Button variant="ghost" disabled={a.pending} onClick={() => a.run(async () => {
          const r = await shareAction(invoiceId);
          if (!r.ok && canLink && /link this customer/i.test(r.message ?? "")) {
            const p = await previewLinkAction(invoiceId);
            if (p.ok && p.match) { setMatch(p.match); return { ok: false, message: "Confirm the business below." }; }
          }
          return r;
        })}>{a.pending ? "Sending…" : "Send to buyer"}</Button>
      )}
      {match && (
        <div className="rounded border border-[var(--line)] p-2 text-xs">
          <p>Exact GSTIN match on AccuLedger: <strong>{match.legalName}</strong> ({match.gstin}).</p>
          <p className="text-[var(--muted)]">{match.verificationState === "PROVIDER_VERIFIED" ? "GSTIN verified by a provider." : "GSTIN not verified by a provider: the match is on GSTIN only."}</p>
          <div className="mt-1 flex gap-2">
            <Button disabled={a.pending} onClick={() => a.run(() => linkAndShareAction(invoiceId, match.orgId))}>Link and send</Button>
            <Button variant="ghost" onClick={() => setMatch(null)}>Cancel</Button>
          </div>
        </div>
      )}
      <Status m={a.msg} />
    </div>
  );
}

/** Buyer: Accept or Dispute the invoice exactly as shown (the snapshot hash travels with the decision). */
export function RespondPanel({ sharedId, hash, items }: { sharedId: string; hash: string; items: { lineNo: number; description: string; quantity: string }[] }) {
  const a = useAct();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<Category>("QUANTITY_MISMATCH");
  const [reason, setReason] = useState("");
  const [total, setTotal] = useState("");
  const [invNo, setInvNo] = useState("");
  const [qty, setQty] = useState<Record<number, string>>({});
  const [evidence, setEvidence] = useState("");
  const submit = () => a.run(async () => {
    const totalPaise = total.trim() ? parseMoneyToPaise(total) : undefined;
    if (totalPaise === null) return { ok: false, message: "Enter the total as a number, e.g. 4720.00" };
    const claimedItems = Object.entries(qty).filter(([, v]) => v.trim()).map(([k, v]) => ({ lineNo: Number(k), quantity: v.trim() }));
    return disputeAction(sharedId, hash, {
      category, reason,
      buyerClaimed: { ...(totalPaise !== undefined ? { totalPaise } : {}), ...(invNo.trim() ? { invoiceNumber: invNo.trim() } : {}), ...(claimedItems.length ? { items: claimedItems } : {}) },
      evidence: evidence.trim() ? [{ label: evidence.trim() }] : [],
    });
  });
  return (
    <section aria-label="Your decision" className="space-y-3 rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4">
      <p className="text-sm">Accepting puts this bill in your purchases, money to pay and GST you can claim, exactly as shown above.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={a.pending} onClick={() => a.run(() => acceptAction(sharedId, hash))}>Accept</Button>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Dispute</Button>
      </div>
      {open && (
        <div className="grid gap-2 text-sm">
          <label>What is wrong?
            <select className={input} value={category} onChange={(e) => setCategory(e.target.value as Category)}>
              {Object.entries(CATEGORIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label>Reason (shared with the seller)<textarea className={input} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <fieldset className="grid gap-2 rounded border border-[var(--line)] p-2">
            <legend className="px-1 text-xs text-[var(--muted)]">Your values (optional). The seller&apos;s invoice is kept unchanged next to these.</legend>
            <label>Correct total (₹)<input className={input} inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} /></label>
            {category === "INVOICE_NUMBER_MISMATCH" && <label>Correct invoice number<input className={input} value={invNo} onChange={(e) => setInvNo(e.target.value)} /></label>}
            {items.map((it) => (
              <label key={it.lineNo}>Line {it.lineNo} quantity received ({it.description}, invoiced {Number(it.quantity)})
                <input className={input} inputMode="decimal" value={qty[it.lineNo] ?? ""} onChange={(e) => setQty({ ...qty, [it.lineNo]: e.target.value })} />
              </label>
            ))}
          </fieldset>
          <label>Evidence reference (e.g. GRN-77, delivery challan number)<input className={input} value={evidence} onChange={(e) => setEvidence(e.target.value)} /></label>
          <div><Button disabled={a.pending || reason.trim().length < 3} onClick={submit}>Open dispute</Button></div>
        </div>
      )}
      <Status m={a.msg} />
    </section>
  );
}

/** Actions available on a discrepancy case for the current side. */
export function CaseActions({ sharedId, caseId, actions, interState }: { sharedId: string; caseId: string; actions: CaseAction[]; interState: boolean }) {
  const a = useAct();
  const [act, setAct] = useState<CaseAction | null>(null);
  const [note, setNote] = useState("");
  const [cn, setCn] = useState({ taxable: "", cgst: "", sgst: "", igst: "" });
  if (actions.length === 0) return null;
  const go = () => a.run(async () => {
    if (!act) return { ok: false, message: "Choose an action." };
    if (act === "ADD_EVIDENCE") return caseAction(sharedId, caseId, act, { evidence: { label: note } });
    if (act === "SELLER_CREDIT_NOTE") {
      const p = (s: string) => (s.trim() ? parseMoneyToPaise(s) : 0);
      const v = { taxablePaise: p(cn.taxable), cgstPaise: p(cn.cgst), sgstPaise: p(cn.sgst), igstPaise: p(cn.igst) };
      if (Object.values(v).some((x) => x === null)) return { ok: false, message: "Enter amounts as numbers, e.g. 1000.00" };
      return caseAction(sharedId, caseId, act, { ...v, note });
    }
    return caseAction(sharedId, caseId, act, note.trim() ? { note } : {});
  });
  return (
    <div className="space-y-2 border-t border-[var(--line)] pt-3 text-sm">
      <div className="flex flex-wrap gap-2">
        {actions.map((x) => <Button key={x} variant={act === x ? "primary" : "ghost"} onClick={() => { setAct(x); a.setMsg(null); }}>{ACTION_LABELS[x]}</Button>)}
      </div>
      {act && (
        <div className="grid gap-2">
          {act === "SELLER_CREDIT_NOTE" && (
            <div className="grid grid-cols-2 gap-2">
              <label>Taxable value (₹)<input className={input} inputMode="decimal" value={cn.taxable} onChange={(e) => setCn({ ...cn, taxable: e.target.value })} /></label>
              {interState
                ? <label>IGST (₹)<input className={input} inputMode="decimal" value={cn.igst} onChange={(e) => setCn({ ...cn, igst: e.target.value })} /></label>
                : <>
                    <label>CGST (₹)<input className={input} inputMode="decimal" value={cn.cgst} onChange={(e) => setCn({ ...cn, cgst: e.target.value })} /></label>
                    <label>SGST/UTGST (₹)<input className={input} inputMode="decimal" value={cn.sgst} onChange={(e) => setCn({ ...cn, sgst: e.target.value })} /></label>
                  </>}
              <p className="col-span-2 text-xs text-[var(--muted)]">The original invoice stays unchanged. The credit note is posted to your ledger now and to the buyer&apos;s when they accept the resolution.</p>
            </div>
          )}
          {act === "SELLER_CANCEL" && <p className="text-xs text-[var(--muted)]">Cancelling reverses this invoice in your ledger. Its contents are kept for the record. Reverse any recorded payments first.</p>}
          <label>{act === "ADD_EVIDENCE" ? "Evidence reference" : act === "COMMENT" ? "Comment" : "Note"}<textarea className={input} rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div><Button disabled={a.pending} onClick={go}>{ACTION_LABELS[act]}</Button></div>
        </div>
      )}
      <Status m={a.msg} />
    </div>
  );
}

export function PaymentForm({ invoices }: { invoices: { id: string; label: string }[] }) {
  const a = useAct();
  const [f, setF] = useState({ invoiceId: invoices[0]?.id ?? "", amount: "", method: "BANK_TRANSFER", receivedOn: new Date().toISOString().slice(0, 10), reference: "" });
  if (invoices.length === 0) return <p className="text-sm text-[var(--muted)]">No open invoices.</p>;
  return (
    <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
      <label className="sm:col-span-2">Invoice<select className={input} value={f.invoiceId} onChange={(e) => setF({ ...f, invoiceId: e.target.value })}>{invoices.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}</select></label>
      <label>Amount (₹)<input className={input} inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
      <label>Method<select className={input} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{["BANK_TRANSFER", "UPI", "CHEQUE", "CASH", "CARD", "NETBANKING", "OTHER"].map((m) => <option key={m} value={m}>{m.replace("_", " ").toLowerCase()}</option>)}</select></label>
      <label>Date<input type="date" className={input} value={f.receivedOn} onChange={(e) => setF({ ...f, receivedOn: e.target.value })} /></label>
      <label>Reference<input className={input} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></label>
      <div className="sm:col-span-2">
        <Button disabled={a.pending} onClick={() => a.run(async () => {
          const amountPaise = parseMoneyToPaise(f.amount);
          if (!amountPaise) return { ok: false, message: "Enter an amount." };
          return recordPaymentAction({ invoiceId: f.invoiceId, amountPaise, method: f.method, receivedOn: f.receivedOn, reference: f.reference || undefined });
        })}>Record payment</Button>
      </div>
      <Status m={a.msg} />
    </div>
  );
}
export function ReversePaymentButton({ paymentId }: { paymentId: string }) {
  const a = useAct();
  const [reason, setReason] = useState("");
  return (
    <span className="inline-flex items-center gap-1">
      <input aria-label="Reversal reason" placeholder="Reason" className="rounded border border-[var(--line)] px-1 text-xs" value={reason} onChange={(e) => setReason(e.target.value)} />
      <Button variant="ghost" disabled={a.pending || reason.trim().length < 3} onClick={() => a.run(() => reversePaymentAction(paymentId, reason))}>Reverse</Button>
      <Status m={a.msg} />
    </span>
  );
}
export function MarkReadButton({ id }: { id?: string }) {
  const a = useAct();
  return <Button variant="ghost" disabled={a.pending} onClick={() => a.run(() => markReadAction(id))}>{id ? "Mark read" : "Mark all read"}</Button>;
}
