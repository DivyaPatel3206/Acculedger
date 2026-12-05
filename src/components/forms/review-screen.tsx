"use client";
import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { confirmAction, retryAction, saveReviewAction } from "@/server/documents/actions";
import { parseMoneyToPaise } from "@/server/extraction/parse-utils";
import type { Reviewed, ReviewedItem } from "@/server/extraction/reviewed";
import type { Issue } from "@/server/extraction/types";
import { HsnAssist } from "@/components/forms/hsn-assist";
import { HsnHint } from "@/components/forms/hsn-hint";
import { bpToPercent, percentToBp } from "@/lib/gst-rate";

export function RetryButton({ jobId }: { jobId: string }) {
  const r = useRouter();
  const [p, start] = useTransition();
  return <Button variant="secondary" disabled={p} onClick={() => start(async () => { await retryAction(jobId); r.refresh(); })}>{p ? "Retrying…" : "Retry"}</Button>;
}

type Ui = Record<string, string>;
const MONEY = new Set(["taxableValuePaise", "cgstPaise", "sgstPaise", "igstPaise", "otherChargesPaise", "totalPaise", "unitPricePaise", "discountPaise", "taxablePaise"]);
const rupees = (p: number | null | undefined) => (p === null || p === undefined ? "" : (p / 100).toFixed(2));
const leaf = (k: string) => k.split(".").pop()!;
function flat(r: Reviewed): Ui {
  const o: Ui = {};
  for (const [k, v] of Object.entries(r)) if (k !== "items") o[k] = MONEY.has(k) ? rupees(v as number | null) : ((v as string | null) ?? "");
  r.items.forEach((it, i) => Object.entries(it).forEach(([k, v]) => (o[`items.${i}.${k}`] = MONEY.has(k) ? rupees(v as number | null) : k === "taxRateBp" ? bpToPercent(v as number | null) : v === null || v === undefined ? "" : String(v))));
  return o;
}
const ITEM_KEYS = ["description", "hsn", "quantity", "unit", "unitPricePaise", "discountPaise", "taxablePaise", "taxRateBp"] as const;
function build(u: Ui, n: number): { value: Reviewed; bad: string[] } {
  const bad: string[] = [];
  const val = (k: string) => {
    const s = (u[k] ?? "").trim();
    if (s === "") return null;
    if (MONEY.has(leaf(k))) { const p = parseMoneyToPaise(s); if (p === null) bad.push(k); return p; }
    if (leaf(k) === "taxRateBp") { const x = percentToBp(s); if (x === null) bad.push(k); return x; }
    return s;
  };
  const top = (k: string) => val(k) as never;
  const items = Array.from({ length: n }, (_, i) => Object.fromEntries(ITEM_KEYS.map((k) => [k, val(`items.${i}.${k}`)])) as ReviewedItem);
  return {
    bad,
    value: {
      sellerName: top("sellerName"), sellerGstin: top("sellerGstin"), buyerName: top("buyerName"), buyerGstin: top("buyerGstin"),
      invoiceNumber: top("invoiceNumber"), invoiceDate: top("invoiceDate"), dueDate: top("dueDate"), poReference: top("poReference"), paymentTerms: top("paymentTerms"),
      items, taxableValuePaise: top("taxableValuePaise"), cgstPaise: top("cgstPaise"), sgstPaise: top("sgstPaise"), igstPaise: top("igstPaise"),
      otherChargesPaise: top("otherChargesPaise"), totalPaise: top("totalPaise"),
    },
  };
}
const CP: Record<string, Record<"SALES" | "PURCHASE", string[]>> = {
  RETAILER: { SALES: ["CUSTOMER", "RETAILER"], PURCHASE: ["SUPPLIER", "RETAILER"] },
  SUPPLIER: { SALES: ["RETAILER"], PURCHASE: ["INDUSTRY"] },
  INDUSTRY: { SALES: ["SUPPLIER"], PURCHASE: [] },
};
const LOW = 0.7;
/** Often blank on a real bill, so a blank is not a warning. */
const OPTIONAL = new Set(["poReference", "paymentTerms", "discountPaise", "igstPaise", "cgstPaise", "sgstPaise", "otherChargesPaise", "unit"]);

type Props = {
  resultId: string; version: number; state: string; orgType: string; canWrite: boolean; fileUrl: string; mimeType: string; fileName: string;
  pages: { pageNo: number; text: string; confidence: number | null; readable: boolean; engine: string }[];
  original: Reviewed; reviewed: Reviewed; issues: Issue[]; conf: Record<string, number>; engine: string; extractor: string;
  /** Onboarding: where to go once the first bill is confirmed. */
  next?: { href: string; label: string };
};
export function ReviewScreen(p: Props) {
  const [ui, setUi] = useState<Ui>(() => flat(p.reviewed));
  const [n, setN] = useState(p.reviewed.items.length);
  const [version, setVersion] = useState(p.version);
  const [issues, setIssues] = useState(p.issues);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [kind, setKind] = useState<"SALES" | "PURCHASE">(p.orgType === "RETAILER" ? "PURCHASE" : "SALES");
  const [cp, setCp] = useState("");
  const [ack, setAck] = useState(false);
  const [done, setDone] = useState(p.state === "CONFIRMED");
  const [busy, start] = useTransition();
  const [tab, setTab] = useState<"details" | "photo">("details");
  const orig = useMemo(() => flat(p.original), [p.original]);
  const locked = done || !p.canWrite;
  const errors = issues.filter((i) => i.severity === "error"), warns = issues.filter((i) => i.severity === "warning");
  const issueFor = (k: string) => issues.find((i) => i.field === k);
  const set = (k: string, v: string) => { setUi((u) => ({ ...u, [k]: v })); setDirty(true); };
  const cps = CP[p.orgType]?.[kind] ?? [];

  const fid = (k: string) => `f-${k.replaceAll(".", "-")}`;
  const field = (k: string, label: string, wide?: boolean) => {
    const is = issueFor(k), c = p.conf[k], notFound = !OPTIONAL.has(leaf(k)) && (orig[k] ?? "") === "" && (ui[k] ?? "") === "";
    const unsure = c !== undefined && c < LOW && (orig[k] ?? "") !== "";
    const flag = is?.severity === "error" ? "border-[var(--danger)] bg-[var(--danger-bg)]" : is || unsure || notFound ? "border-[var(--warn)] bg-[var(--warn-bg)]" : "border-[var(--line-strong)]";
    const changed = (ui[k] ?? "") !== (orig[k] ?? "");
    return (
      <label key={k} className={`block ${wide ? "sm:col-span-2" : ""}`}>
        <span className="flex items-baseline justify-between gap-2 text-[0.8125rem] font-medium">
          {label}
          {c !== undefined && c > 0 && <span className={`font-normal ${unsure ? "text-[var(--warn)]" : "text-[var(--muted)]"}`}>{unsure ? "Not sure · " : ""}read {Math.round(c * 100)}%</span>}
        </span>
        <input id={fid(k)} disabled={locked} value={ui[k] ?? ""} onChange={(e) => set(k, e.target.value)} aria-invalid={is?.severity === "error"} className={`mt-1 w-full rounded-lg border px-3 text-[0.9375rem] ${flag}`} />
        {changed && <span className="mt-0.5 block text-[0.75rem] text-[var(--muted)]">The bill showed: {(orig[k] ?? "") || "nothing"}</span>}
        {is && <span className={`mt-0.5 block text-[0.75rem] ${is.severity === "error" ? "text-[var(--danger)]" : "text-[var(--warn)]"}`}>{is.message}</span>}
      </label>
    );
  };
  const save = async () => {
    const { value, bad } = build(ui, n);
    if (bad.length) { setMsg({ ok: false, text: "Some amounts are not valid numbers (use e.g. 1250.50)." }); return null; }
    const r = await saveReviewAction(p.resultId, version, value);
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return null; }
    setVersion(r.version); setIssues(r.issues); setDirty(false);
    return r.version;
  };
  const confirm = () => start(async () => {
    setMsg(null);
    const v = dirty ? await save() : version;
    if (v === null) return;
    const r = await confirmAction(p.resultId, { kind, counterpartyType: cp as never, acknowledgeWarnings: ack, expectedVersion: v });
    if (r.ok) {
      setDone(true);
      const extra = [r.syncMessage, r.taxReviewRequired ? `GST treatment flagged for review (${r.taxRuleVersion ?? "no rule set"}).` : null].filter(Boolean).join(" ");
      setMsg({ ok: true, text: `Confirmed and recorded as ${r.txnNumber}${r.idempotent ? " (it was already recorded)" : ""}.${extra ? ` ${extra}` : ""}` });
    }
    else { if (r.issues) setIssues(r.issues); setMsg({ ok: false, text: r.message }); }
  });

  // Why Confirm is disabled, written on the button (design spec).
  const blocker = done ? null : errors.length ? `Fix ${errors.length} problem${errors.length === 1 ? "" : "s"} to confirm` : !cp ? "Choose who the other party is" : warns.length && !ack ? "Tick that you checked the warnings" : null;
  const sec = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6";
  const legend = "mb-3 text-[1.125rem] font-semibold leading-[1.625rem]";
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href="/ocr-upload" className="-ml-2 inline-flex min-h-11 items-center px-2 text-[0.8125rem] font-medium text-[var(--brand)] sm:min-h-9">← Bills</Link>
          <h1 className="mt-1 text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{done ? "Bill confirmed" : "Check this bill"}</h1>
          <p className="truncate text-[0.8125rem] text-[var(--muted)]">{p.fileName}</p>
        </div>
        <span role="status" className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[0.8125rem] font-medium ${done ? "border-[var(--ok-line)] bg-[var(--ok-bg)] text-[var(--ok)]" : "border-[var(--warn-line)] bg-[var(--warn-bg)] text-[var(--warn)]"}`}>
          {done ? "Confirmed" : "Nothing is recorded until you confirm"}
        </span>
      </header>

      {!done && issues.length > 0 && (
        <section aria-label="Problems" className={`rounded-xl border p-4 ${errors.length ? "border-[var(--danger-line)] bg-[var(--danger-bg)]" : "border-[var(--warn-line)] bg-[var(--warn-bg)]"}`}>
          <p className="font-semibold">{errors.length ? `${errors.length} problem${errors.length === 1 ? "" : "s"} to fix` : "Nothing to fix"}{warns.length ? ` · ${warns.length} thing${warns.length === 1 ? "" : "s"} to check` : ""}</p>
          <ul className="mt-2 space-y-1 text-[0.875rem]">
            {issues.map((i, x) => (
              <li key={x} className="flex gap-2">
                <span className={`font-medium ${i.severity === "error" ? "text-[var(--danger)]" : "text-[var(--warn)]"}`}>{i.severity === "error" ? "Fix" : "Check"}</span>
                {i.field ? <a href={`#${fid(i.field)}`} className="inline-flex min-h-10 items-center underline underline-offset-2">{i.message}</a> : <span>{i.message}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div role="tablist" aria-label="View" className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--surface-1)] p-1 lg:hidden">
        {(["details", "photo"] as const).map((t) => (
          <button key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)} className={`min-h-10 rounded-md text-[0.875rem] ${tab === t ? "bg-[var(--surface-0)] font-medium shadow-sm" : "text-[var(--ink-2)]"}`}>{t === "details" ? "Details" : "Bill photo"}</button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <section aria-label="Bill photo" className={`space-y-3 lg:sticky lg:top-20 lg:block lg:self-start ${tab === "photo" ? "block" : "hidden"}`}>
          <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface-1)]">
            {p.mimeType === "application/pdf" ? <iframe title="The bill" src={p.fileUrl} className="h-[72vh] w-full" />
              // eslint-disable-next-line @next/next/no-img-element
              : <img alt="The bill" src={p.fileUrl} className="max-h-[72vh] w-full object-contain" />}
          </div>
          <p className="text-[0.75rem] text-[var(--muted)]">Private link, valid for 5 minutes. Reload the page if the file stops loading.</p>
          <details className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-3 text-[0.8125rem]">
            <summary className="cursor-pointer font-medium">Text read from the bill</summary>
            {p.pages.map((pg) => (
              <div key={pg.pageNo} className="mt-2">
                <div className="text-[var(--muted)]">Page {pg.pageNo} · {pg.engine}{pg.confidence !== null ? ` · ${Math.round(pg.confidence * 100)}%` : ""}{pg.readable ? "" : " · could not read"}</div>
                <pre className="whitespace-pre-wrap break-words">{pg.text || "(no text)"}</pre>
              </div>
            ))}
            <p className="mt-2 text-[var(--muted)]">Reader: {p.engine}. Details found by: {p.extractor} (rules; the percentage is a rough guide, not a probability).</p>
          </details>
        </section>

        <section aria-label="Details" className={`space-y-5 lg:block ${tab === "details" ? "block" : "hidden"}`}>
          <div className={sec}><fieldset><legend className={legend}>Who</legend><div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {field("sellerName", "Seller")}{field("sellerGstin", "Seller GSTIN")}{field("buyerName", "Buyer")}{field("buyerGstin", "Buyer GSTIN")}
          </div></fieldset></div>
          <div className={sec}><fieldset><legend className={legend}>Bill</legend><div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {field("invoiceNumber", "Bill number")}{field("invoiceDate", "Bill date (YYYY-MM-DD)")}{field("dueDate", "Due date (YYYY-MM-DD)")}
            {field("poReference", "Order / reference")}{field("paymentTerms", "Payment terms", true)}
          </div></fieldset></div>
          <div className={sec}><fieldset><legend className={legend}>Items (amounts in ₹)</legend><div className="space-y-3">
            {Array.from({ length: n }, (_, i) => (
              <div key={i} className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--line)] p-3 sm:grid-cols-4">
                <div className="sm:col-span-2">{field(`items.${i}.description`, `Item ${i + 1}`)}</div>
                {field(`items.${i}.hsn`, "HSN/SAC")}{field(`items.${i}.quantity`, "Quantity")}
                {field(`items.${i}.unit`, "Unit")}{field(`items.${i}.unitPricePaise`, "Rate")}{field(`items.${i}.discountPaise`, "Discount")}{field(`items.${i}.taxablePaise`, "Amount before tax")}
                {field(`items.${i}.taxRateBp`, "GST rate (%)")}
                {!locked && !(ui[`items.${i}.hsn`] ?? "").trim() && <div className="sm:col-span-4"><HsnHint text={ui[`items.${i}.description`] ?? ""} current={ui[`items.${i}.hsn`]} onUse={(c) => set(`items.${i}.hsn`, c)} /></div>}
                {!locked && <div className="sm:col-span-4"><HsnAssist compact description={ui[`items.${i}.description`] ?? ""} onPick={(c) => set(`items.${i}.hsn`, c)} /></div>}
              </div>
            ))}
            {!locked && <Button variant="secondary" size="sm" type="button" onClick={() => { setN(n + 1); setDirty(true); }}>Add an item</Button>}
          </div></fieldset></div>
          <div className={sec}><fieldset><legend className={legend}>Totals (₹)</legend><div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {field("taxableValuePaise", "Before tax")}{field("cgstPaise", "CGST")}{field("sgstPaise", "SGST")}
            {field("igstPaise", "IGST")}{field("otherChargesPaise", "Other charges / round-off")}{field("totalPaise", "Total")}
          </div></fieldset></div>

          {!locked && (
            <div className={`${sec} space-y-4`}>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block text-[0.8125rem] font-medium">This bill is my business&apos;s
                  <select className="mt-1 w-full rounded-lg border px-3 text-[0.9375rem]" value={kind} onChange={(e) => { setKind(e.target.value as never); setCp(""); }}>
                    {(CP[p.orgType]?.SALES.length ? ["SALES"] : []).concat(CP[p.orgType]?.PURCHASE.length ? ["PURCHASE"] : []).map((k) => <option key={k} value={k}>{k === "SALES" ? "Sale (I sent this bill)" : "Purchase (I received this bill)"}</option>)}
                  </select></label>
                <label className="block text-[0.8125rem] font-medium">The other party is a
                  <select className="mt-1 w-full rounded-lg border px-3 text-[0.9375rem]" value={cp} onChange={(e) => setCp(e.target.value)}>
                    <option value="">Choose…</option>{cps.map((c) => <option key={c} value={c}>{c.toLowerCase()}</option>)}
                  </select></label>
              </div>
              {warns.length > 0 && <label className="flex gap-2 text-[0.875rem]"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />I have checked the things above (including HSN and GST) and take responsibility for them.</label>}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
                <Button type="button" variant="secondary" disabled={busy || !dirty} onClick={() => start(async () => { setMsg(null); const v = await save(); if (v) setMsg({ ok: true, text: "Saved and checked again. Your changes are kept in the history." }); })}>Save changes</Button>
                <Button type="button" block={false} className="w-full sm:w-auto" disabled={busy || !!blocker} onClick={confirm}>{busy ? "Working…" : blocker ?? "Confirm bill"}</Button>
              </div>
            </div>
          )}
          {msg && <p role="status" className={`rounded-lg p-3 text-[0.875rem] ${msg.ok ? "bg-[var(--ok-bg)] text-[var(--ok)]" : "bg-[var(--danger-bg)] text-[var(--danger)]"}`}>{msg.text}</p>}
          {done && p.next && <Link href={p.next.href} className="inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--brand)] px-4 font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)]">{p.next.label}</Link>}
        </section>
      </div>
    </div>
  );
}
