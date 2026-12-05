import Link from "next/link";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { hsnLabels, productsWithHsn, rememberedHsnMatches } from "@/server/hsn/hsn.service";
import { ApplyRememberedHsn } from "@/components/forms/automation-forms";
import { HsnLookup } from "@/components/forms/hsn-lookup";
import { hsnAccuracy, type Rate } from "@/server/hsn/eval";
import { HsnAssist } from "@/components/forms/hsn-assist";
import { SummaryCard } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status";
import { FilterRow, Layer, MoreDetails, Needs, Numbers, PageHeader, type Need } from "@/components/page-layout";
import { shortDate } from "@/lib/format";

/**
 * Products (design spec): search comes first ("Find a code") → products without an HSN code and codes decided before,
 * ready to apply → the product list. A person always chooses the code; suggestions never set it.
 */
type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function ProductsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "products:read", { orgId })) return <PageHeader title="Products" sub="Your role does not include products." />;
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 80), hsn = one(sp.hsn).replace(/\D/g, "").slice(0, 8), show = one(sp.show) === "missing" ? "missing" : "all";
  const [{ products, master }, labels] = await Promise.all([productsWithHsn(s.actor, orgId), hsnLabels(s.actor, orgId)]);
  const acc = hsnAccuracy(labels);
  const pct = (r: Rate) => (r.rate == null ? "—" : `${Math.round(r.rate * 100)}%`);
  const write = can(s.actor, "products:write", { orgId });
  const remembered = write ? await rememberedHsnMatches(s.actor, orgId) : [];
  const missing = products.filter((p) => !p.hsnCode), retired = products.filter((p) => p.hsnCode?.status === "RETIRED");
  const mismatch = products.filter((p) => p.hsnCode?.gstRateBp != null && p.hsnCode.gstRateBp !== p.gstRateBp);
  const ql = q.toLowerCase();
  const list = products.filter((p) => (show === "missing" ? !p.hsnCode : true) && (!ql || p.name.toLowerCase().includes(ql) || p.sku.toLowerCase().includes(ql)));
  const n = (k: number, o: string, m = `${o}s`) => `${k} ${k === 1 ? o : m}`;

  const needs: Need[] = [];
  if (missing.length) needs.push({ tone: "warn", title: `${n(missing.length, "product")} without an HSN code`, line: "Bills need 4 digits up to ₹5 crore turnover, 6 above.", href: "/products?show=missing#list", action: "Add codes" });
  if (retired.length) needs.push({ tone: "danger", title: `${n(retired.length, "code")} retired in the latest list`, line: "Choose the new code for these products.", href: "#list", action: "Re-check" });
  if (mismatch.length) needs.push({ tone: "warn", title: `${n(mismatch.length, "product")} with a different GST rate`, line: "Your rate differs from the rate listed for the code. Check which applies.", href: "#list", action: "Check rates" });

  return (
    <div className="space-y-8">
      <PageHeader kicker="Directory / Products" title="Products" sub="Items you buy and sell, and their HSN or SAC codes." />

      <Layer id="find-h" title="Find a code" sub={`Type an everyday name (like "shoes") or a code. Searches the whole ${master ? `${master.versionLabel} directory` : "directory"} as you type.`}>
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6">
          <HsnLookup initial={hsn || ""} />
          {master?.isSample && <p className="mt-2 text-[0.8125rem] font-medium text-[var(--warn)]">The loaded list is sample data, not the official directory.</p>}
          {!master && <p className="mt-2 text-[0.8125rem] font-medium text-[var(--warn)]">No HSN directory has been imported yet (pnpm hsn:import).</p>}
        </div>
      </Layer>

      <Layer id="Where you stand">
        <Numbers>
          <SummaryCard label="Products" value={String(products.length)} context={`${products.length - missing.length} have an HSN or SAC code.`} />
          <SummaryCard label="Without a code" value={String(missing.length)} context={missing.length ? "Add one before the next bill." : "Every product has a code."} href={missing.length ? "/products?show=missing#list" : undefined} linkLabel="See them" />
          <SummaryCard label="Suggestions that were right" value={pct(acc.exact)} context={acc.decisions ? `Exact code, from ${n(acc.decisions, "decision")} in this business.` : "Measured once people confirm suggestions."} />
        </Numbers>
      </Layer>

      <Layer id="needs-h" title="What needs you">
        {remembered.length > 0 && <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6" aria-label="Codes decided before"><ApplyRememberedHsn items={remembered} /></div>}
        <Needs needs={needs} clearLine="Every product has a current code with a matching GST rate." />
      </Layer>

      <Layer id="list" title="Your products">
        <FilterRow label="Show products" options={[
          { label: "All", href: `/products?show=all${q ? `&q=${encodeURIComponent(q)}` : ""}#list`, count: products.length, active: show === "all" },
          { label: "Without a code", href: `/products?show=missing${q ? `&q=${encodeURIComponent(q)}` : ""}#list`, count: missing.length, active: show === "missing" },
        ]} />
        {q && <p className="text-[0.875rem]">Showing products matching &ldquo;{q}&rdquo;. <Link className="font-medium text-[var(--brand)]" href={`/products?show=${show}#list`}>Show all</Link></p>}
        <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-0)] text-[0.875rem]">
          {list.length === 0 && <li className="p-4 text-[var(--muted)]">{products.length ? "No products match." : "No products yet."}</li>}
          {list.map((p) => (
            <li key={p.id} className="space-y-1.5 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span className="min-w-0"><span className="font-medium">{p.name}</span><span className="block text-[0.8125rem] text-[var(--muted)]">{p.sku} · GST {p.gstRateBp / 100}%</span></span>
                {p.hsnCode
                  ? <span className="text-right"><span className="font-semibold">HSN {p.hsnCode.code}</span><span className="block text-[0.75rem] text-[var(--muted)]">{p.hsnConfirmedAt ? `Decided ${shortDate(p.hsnConfirmedAt)}` : "Not decided by a person"}</span></span>
                  : <StatusPill tone="warn">No code yet</StatusPill>}
              </div>
              {p.hsnCode?.status === "RETIRED" && <p className="text-[0.8125rem] font-medium text-[var(--danger)]">This code was retired in the latest list. Choose the new one.</p>}
              {p.hsnCode?.gstRateBp != null && p.hsnCode.gstRateBp !== p.gstRateBp && <p className="text-[0.8125rem] text-[var(--warn)]">The list gives {p.hsnCode.gstRateBp / 100}% for this code; your product uses {p.gstRateBp / 100}%. Check which applies.</p>}
              {write && <HsnAssist description={p.name} productId={p.id} compact />}
            </li>
          ))}
        </ul>
      </Layer>

      <MoreDetails title="How good are the suggestions?" sub={acc.decisions ? `${n(acc.decisions, "decision")} measured` : "Not measured yet"}>
        {acc.decisions === 0 ? (
          <p className="text-[0.875rem] text-[var(--muted)]">Measured once people confirm or correct suggestions. Each decision becomes a labelled example.</p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {([["Exact code", acc.exact], ["Same heading (4 digits)", acc.heading], ["Same chapter (2 digits)", acc.chapter], ["Right code among choices", acc.candidateRecall]] as const).map(([k, r]) => (
                <div key={k} className="rounded-xl border border-[var(--line)] bg-[var(--surface-1)] p-3"><dt className="text-[0.8125rem] text-[var(--muted)]">{k}</dt><dd className="text-[1.25rem] font-semibold">{pct(r)}</dd><dd className="text-[0.75rem] text-[var(--muted)]">{r.hits} of {r.of}</dd></div>
              ))}
            </dl>
            <p className="text-[0.8125rem] text-[var(--muted)]">If the right code is often among the choices but not first, ranking is the weak step; if it is often missing, the search or the list is.</p>
            <a className="inline-flex min-h-11 items-center text-[0.875rem] font-medium text-[var(--brand)]" href="/api/hsn/labels">Download confirmed labels (CSV)</a>
          </>
        )}
      </MoreDetails>
    </div>
  );
}
