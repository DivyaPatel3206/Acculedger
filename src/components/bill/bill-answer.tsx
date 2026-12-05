"use client";
import { useState, useTransition } from "react";
import { CircleCheck, MessageSquareWarning } from "lucide-react";
import { answerBillAction } from "@/server/billing/actions";
import { useT } from "@/i18n/client";

/** The only two buttons on a buyer's bill (design spec): "This is right" and "Something's wrong". */
export function BillAnswer({ token, answered, cancelled }: { token: string; answered: "ACCEPTED" | "PROBLEM" | null; cancelled: boolean }) {
  const t = useT();
  const [state, setState] = useState<"ACCEPTED" | "PROBLEM" | null>(answered);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const send = (r: "ACCEPTED" | "PROBLEM") => start(async () => {
    setErr(null);
    const x = await answerBillAction(token, r, r === "PROBLEM" ? note.trim() : null);
    if (x.ok) setState(r);
    else if (x.reason === "answered") setState(((x as { response?: string }).response as "ACCEPTED" | "PROBLEM") ?? r);
    else setErr(t(`bill.errors.${x.reason ?? "not_found"}`));
  });

  if (cancelled) return <p className="rounded-xl bg-[var(--surface-1)] p-4 text-[0.9375rem]">{t("bill.cancelledNote")}</p>;
  if (state)
    return (
      <p role="status" className="flex items-start gap-3 rounded-xl border border-[var(--ok-line)] bg-[var(--ok-bg)] p-4 text-[0.9375rem]">
        <CircleCheck size={22} className="mt-0.5 shrink-0 text-[var(--ok)]" aria-hidden />
        <span>{state === "ACCEPTED" ? t("bill.thanksRight") : t("bill.thanksProblem")}</span>
      </p>
    );
  return (
    <div className="space-y-3">
      {!writing ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button type="button" disabled={pending} onClick={() => send("ACCEPTED")} className="min-h-12 rounded-lg bg-[var(--brand)] px-5 text-[1rem] font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)] disabled:opacity-60">{t("bill.right")}</button>
          <button type="button" disabled={pending} onClick={() => setWriting(true)} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg border border-[var(--line-strong)] bg-[var(--surface-0)] px-5 text-[1rem] font-medium hover:border-[var(--danger)]"><MessageSquareWarning size={18} aria-hidden />{t("bill.wrong")}</button>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (note.trim()) send("PROBLEM"); }}>
          <label htmlFor="note" className="block text-[0.9375rem] font-medium">{t("bill.whatsWrong")}</label>
          <textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} required placeholder={t("bill.notePlaceholder")}
            className="block w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface-0)] p-3 text-[1rem]" />
          <div className="flex flex-wrap gap-3">
            <button type="submit" disabled={pending || !note.trim()} className="min-h-12 rounded-lg bg-[var(--danger)] px-5 font-medium text-[var(--on-danger)] disabled:opacity-60">{t("bill.sendNote")}</button>
            <button type="button" onClick={() => setWriting(false)} className="min-h-12 px-3 font-medium text-[var(--brand)]">{t("bill.back")}</button>
          </div>
        </form>
      )}
      {err && <p role="alert" className="text-[0.875rem] text-[var(--danger)]">{err}</p>}
      <p className="text-[0.8125rem] text-[var(--muted)]">{t("bill.answerNote")}</p>
    </div>
  );
}
