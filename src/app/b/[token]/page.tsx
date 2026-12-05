import { Suspense } from "react";
import Link from "next/link";
import type { Metadata } from "next";
import { getT, getLocale, MESSAGES } from "@/i18n/server";
import { I18nProvider } from "@/i18n/client";
import { viewBillLink } from "@/server/billing/bill-link.service";
import { BillAnswer } from "@/components/bill/bill-answer";
import { LanguageSwitch } from "@/components/language-switch";
import { BrandMark } from "@/components/brand-mark";
import { Bar } from "@/components/skeleton";
import { inr, shortDate } from "@/lib/format";
import { GST_STATES } from "@/lib/gstin-guess";

export const metadata: Metadata = { title: "A bill shared with you · AccuLedger", robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * The bill a buyer opens from a link (design spec, the shared-invoice loop). No account needed. The seller's name, the
 * total first, items and tax clearly laid out, two answers, and a quiet way to try AccuLedger. It is the product's best
 * advert, so it gets the same care as Home. Nothing here moves money or changes anyone's books.
 */
const P = (s: string) => BigInt(s);

async function Bill({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [b, t, locale] = await Promise.all([viewBillLink(token), getT(), getLocale()]);
  if (!b)
    return (
      <div className="rounded-[20px] border border-[var(--line)] bg-[var(--surface-0)] p-8 text-center">
        <h1 className="text-[1.25rem] font-semibold">{t("bill.goneTitle")}</h1>
        <p className="mt-2 text-[var(--ink-2)]">{t("bill.goneLine")}</p>
      </div>
    );
  const s = b.snapshot, x = s.totals;
  const due = s.dueDate && !b.paid && !b.cancelled ? s.dueDate : null;
  const initial = (s.seller.name.trim()[0] ?? "?").toUpperCase();
  return (
    <I18nProvider locale={locale} messages={{ bill: MESSAGES[locale].bill }} fallback={{ bill: MESSAGES.en.bill }}>
      <div className="mb-4 flex justify-end"><LanguageSwitch current={locale} label={t("lang.label")} /></div>
      <article className="overflow-hidden rounded-[20px] border border-[var(--line)] bg-[var(--surface-0)] shadow-[var(--shadow-float)]">
        <header className="flex items-center gap-4 border-b border-[var(--line)] p-5 sm:p-7">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-[var(--deep)] text-[1.25rem] font-semibold text-[var(--on-deep)]" aria-hidden>{initial}</span>
          <div className="min-w-0">
            <p className="truncate text-[1.125rem] font-semibold">{s.seller.name}</p>
            <p className="text-[0.8125rem] text-[var(--muted)]">{s.seller.gstin ? `GSTIN ${s.seller.gstin}` : t("bill.noGstin")}{s.seller.state ? ` · ${GST_STATES[s.seller.state] ?? s.seller.state}` : ""}</p>
          </div>
        </header>

        <section className="space-y-4 p-5 sm:p-7" aria-labelledby="total-h">
          <p className="text-[0.875rem] text-[var(--ink-2)]">{t("bill.billNo", { number: s.number, date: shortDate(s.issueDate) })}</p>
          <div>
            <p id="total-h" className="text-[0.8125rem] font-medium text-[var(--ink-2)]">{t("bill.total")}</p>
            <p className="text-[2.25rem] font-semibold leading-[2.75rem] tracking-tight">{inr(P(x.totalPaise))}</p>
            <p className={`mt-1 text-[0.9375rem] ${b.paid ? "text-[var(--ok)]" : b.cancelled ? "text-[var(--muted)]" : "text-[var(--ink)]"}`}>
              {b.paid ? t("bill.paid") : b.cancelled ? t("bill.cancelled") : due ? t("bill.due", { date: shortDate(due), amount: inr(BigInt(b.openPaise)) }) : t("bill.open", { amount: inr(BigInt(b.openPaise)) })}
            </p>
          </div>
          <BillAnswer token={token} answered={b.response} cancelled={b.cancelled} />
        </section>

        <section className="border-t border-[var(--line)] p-5 sm:p-7" aria-labelledby="items-h">
          <h2 id="items-h" className="mb-3 font-semibold">{t("bill.items", { count: s.items.length })}</h2>
          <ul className="divide-y divide-[var(--line)]">
            {s.items.map((i, k) => (
              <li key={k} className="py-3">
                <div className="flex items-baseline justify-between gap-3"><span className="font-medium">{i.description}</span><span className="font-semibold">{inr(P(i.totalPaise))}</span></div>
                <p className="text-[0.8125rem] text-[var(--muted)]">{i.quantity.replace(/\.?0+$/, "")}{i.unit ? ` ${i.unit}` : ""} × {inr(P(i.ratePaise))}{i.hsn ? ` · HSN ${i.hsn}` : ""} · GST {i.taxRateBp / 100}%</p>
              </li>
            ))}
          </ul>
          <dl className="mt-4 space-y-1.5 border-t border-[var(--line)] pt-4 text-[0.9375rem]">
            <div className="flex justify-between"><dt className="text-[var(--ink-2)]">{t("bill.beforeTax")}</dt><dd>{inr(P(x.taxablePaise))}</dd></div>
            {P(x.cgstPaise) > 0n && <div className="flex justify-between"><dt className="text-[var(--ink-2)]">CGST</dt><dd>{inr(P(x.cgstPaise))}</dd></div>}
            {P(x.sgstPaise) > 0n && <div className="flex justify-between"><dt className="text-[var(--ink-2)]">SGST/UTGST</dt><dd>{inr(P(x.sgstPaise))}</dd></div>}
            {P(x.igstPaise) > 0n && <div className="flex justify-between"><dt className="text-[var(--ink-2)]">IGST</dt><dd>{inr(P(x.igstPaise))}</dd></div>}
            {P(x.otherPaise) > 0n && <div className="flex justify-between"><dt className="text-[var(--ink-2)]">{t("bill.other")}</dt><dd>{inr(P(x.otherPaise))}</dd></div>}
            <div className="flex justify-between pt-1 text-[1.0625rem] font-semibold"><dt>{t("bill.total")}</dt><dd>{inr(P(x.totalPaise))}</dd></div>
          </dl>
        </section>

        <section className="grid grid-cols-1 gap-4 border-t border-[var(--line)] p-5 text-[0.875rem] sm:grid-cols-2 sm:p-7">
          <div><p className="text-[0.8125rem] text-[var(--muted)]">{t("bill.from")}</p><p className="font-medium">{s.seller.name}</p>{s.seller.gstin && <p className="font-mono text-[0.8125rem]">{s.seller.gstin}</p>}</div>
          <div><p className="text-[0.8125rem] text-[var(--muted)]">{t("bill.to")}</p><p className="font-medium">{s.buyer.name ?? "—"}</p>{s.buyer.gstin && <p className="font-mono text-[0.8125rem]">{s.buyer.gstin}</p>}</div>
          {s.placeOfSupply && <div><p className="text-[0.8125rem] text-[var(--muted)]">{t("bill.placeOfSupply")}</p><p>{GST_STATES[s.placeOfSupply] ?? s.placeOfSupply}</p></div>}
          <div><p className="text-[0.8125rem] text-[var(--muted)]">{t("bill.fingerprint")}</p><p className="break-all font-mono text-[0.75rem]">{b.snapshotHash.slice(0, 16)}…</p></div>
        </section>
      </article>

      <footer className="mt-6 space-y-3 text-center">
        <p className="text-[0.9375rem] text-[var(--ink-2)]">{t("bill.tryLine")} <Link prefetch={false} href={`/b/${token}/join`} className="font-medium text-[var(--brand)] underline-offset-2 hover:underline">{t("bill.tryCta")}</Link></p>
        <p className="inline-flex items-center gap-2 text-[0.8125rem] text-[var(--muted)]"><BrandMark size={16} />{t("bill.poweredBy")}</p>
        <p className="text-[0.75rem] text-[var(--muted)]">{t("bill.linkExpires", { date: shortDate(b.expiresAt) })}</p>
      </footer>
    </I18nProvider>
  );
}

export default function Page(props: { params: Promise<{ token: string }> }) {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-6 sm:py-10">
      <Suspense fallback={<div className="space-y-4" aria-hidden><Bar className="h-16 w-full" /><Bar className="h-40 w-full" /><Bar className="h-64 w-full" /></div>}>
        <Bill {...props} />
      </Suspense>
    </main>
  );
}
