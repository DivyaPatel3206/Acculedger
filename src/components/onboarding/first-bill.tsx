"use client";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { Camera, CircleCheck, Lock, ScanLine } from "lucide-react";
import { uploadAction } from "@/server/documents/actions";
import { useT } from "@/i18n/client";
import { cn } from "@/lib/utils";
import { useDeviceUpload } from "@/components/forms/use-device-upload";

/**
 * Step 3 of the first minute (design spec): "Snap any bill on your desk." The bill is read in front of the person,
 * the fields appearing one by one, and it becomes their first entry once they check and confirm it.
 * Nothing is recorded until they confirm; reading continues on the server if they leave.
 */
type Progress = { state: "reading" | "ready" | "failed"; stage: string; error: string | null; fields: { sellerName: unknown; invoiceNumber: unknown; invoiceDate: unknown; totalPaise: unknown; items: number } | null };
type Up = { ok: boolean; message: string; documentId?: string } | null;

const rupees = (p: unknown) => (typeof p === "number" ? `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : null);

export function FirstBill({ skipHref }: { skipHref: string }) {
  const t = useT();
  const [up, act, pending] = useActionState<Up, FormData>(uploadAction as never, null);
  const form = useRef<HTMLFormElement>(null);
  const { reading, onSubmit } = useDeviceUpload(act);
  const busy = pending || !!reading;
  const [p, setP] = useState<Progress | null>(null);
  const doc = up?.ok ? up.documentId : undefined;

  useEffect(() => {
    if (!doc) return;
    let stop = false, n = 0;
    const tick = async () => {
      try {
        const r = await fetch(`/api/documents/${doc}/progress`, { headers: { accept: "application/json" } });
        if (r.ok) { const j = (await r.json()) as Progress; if (!stop) setP(j); if (j.state !== "reading") return; }
      } catch { /* keep trying for a while */ }
      if (!stop && ++n < 90) setTimeout(tick, 1500);
    };
    tick();
    return () => { stop = true; };
  }, [doc]);

  const rows: [string, unknown][] = p?.fields ? [
    ["from", p.fields.sellerName], ["number", p.fields.invoiceNumber], ["date", p.fields.invoiceDate],
    ["total", rupees(p.fields.totalPaise)], ["items", p.fields.items ? t("onboarding.itemsCount", { count: p.fields.items }) : null],
  ] : [];

  if (!doc)
    return (
      <form ref={form} onSubmit={onSubmit} className="space-y-3">
        <label htmlFor="first-file" className={cn("flex min-h-56 cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-[var(--line-strong)] bg-[var(--surface-0)] px-6 py-10 text-center hover:border-[var(--brand)]", busy && "pointer-events-none opacity-70")}>
          <span className="grid h-14 w-14 place-items-center rounded-full bg-[var(--brand-soft)] text-[var(--brand)]" aria-hidden><Camera size={26} /></span>
          <span className="text-[1.25rem] font-semibold">{reading ? (reading.step === "loading" ? t("onboarding.deviceLoading") : t("onboarding.deviceReading")) : pending ? t("onboarding.uploading") : t("onboarding.snap")}</span>
          <span className="max-w-sm text-[0.875rem] text-[var(--ink-2)]">{t("onboarding.snapHint")}</span>
          <input id="first-file" name="file" type="file" accept="image/jpeg,image/png,application/pdf" capture="environment" required className="sr-only" onChange={() => form.current?.requestSubmit()} />
        </label>
        {up && !up.ok && <p role="alert" className="text-[0.875rem] text-[var(--danger)]">{up.message}</p>}
        <p className="flex items-center gap-1.5 text-[0.8125rem] text-[var(--muted)]"><Lock size={13} aria-hidden /> {t("onboarding.private")}</p>
        <Link href={skipHref} className="inline-flex min-h-11 items-center text-[0.875rem] font-medium text-[var(--brand)]">{t("onboarding.skipBill")}</Link>
      </form>
    );

  return (
    <div className="space-y-4" aria-live="polite">
      <div className="flex items-center gap-3">
        <span className={cn("grid h-10 w-10 place-items-center rounded-full", p?.state === "ready" ? "bg-[var(--ok-bg)] text-[var(--ok)]" : "bg-[var(--brand-soft)] text-[var(--brand)]")} aria-hidden>
          {p?.state === "ready" ? <CircleCheck size={22} /> : <ScanLine size={22} className="motion-safe:animate-pulse" />}
        </span>
        <p className="text-[1.125rem] font-semibold">{p?.state === "ready" ? t("onboarding.readDone") : p?.state === "failed" ? t("onboarding.readFailed") : t("onboarding.reading")}</p>
      </div>
      {p?.state === "failed" && <p className="text-[0.875rem] text-[var(--ink-2)]">{p.error ?? t("onboarding.readFailedHint")}</p>}
      {rows.length > 0 && (
        <dl className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-0)]">
          {rows.map(([k, v], i) => (
            <div key={k} className="al-rise flex items-baseline justify-between gap-3 px-4 py-3" style={{ animationDelay: `${i * 180}ms`, animationFillMode: "both" }}>
              <dt className="text-[0.875rem] text-[var(--muted)]">{t(`onboarding.field.${k}`)}</dt>
              <dd className={cn("text-right font-medium", v == null && "text-[var(--muted)]")}>{v == null || v === "" ? t("onboarding.notRead") : String(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="flex flex-wrap gap-3">
        {p?.state === "ready" && <Link href={`/ocr-upload/${doc}?next=onboarding`} className="inline-flex min-h-12 items-center rounded-lg bg-[var(--brand)] px-5 font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)]">{t("onboarding.checkConfirm")}</Link>}
        <Link href={skipHref} className="inline-flex min-h-12 items-center rounded-lg border border-[var(--line-strong)] px-5 font-medium hover:border-[var(--brand)]">{p?.state === "ready" ? t("onboarding.later") : t("onboarding.skipBill")}</Link>
      </div>
      <p className="text-[0.8125rem] text-[var(--muted)]">{t("onboarding.nothingRecorded")}</p>
    </div>
  );
}
