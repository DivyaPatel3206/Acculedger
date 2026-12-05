import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { getEnv } from "@/lib/env";
import { listFunding, listRatings } from "@/server/funding/funding.service";
import { SIMULATION_NOTICE } from "@/server/funding/simulation";
import { FundingForm, FundingRowActions, RateButton } from "@/components/forms/sim-forms";
import { humanize, inr, shortDate } from "@/lib/format";

const sec = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm";
type Factor = { factor: string; weight: number; score: number; detail: string };

export default async function FundingPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return <p>Business members only.</p>;
  const on = getEnv().FEATURE_FUNDING_ENABLED;
  const ratings = can(s.actor, "parties:read", { orgId }) && can(s.actor, "purchases:read", { orgId }) ? await listRatings(s.actor, orgId) : null;
  const funding = on && can(s.actor, "funding:read", { orgId }) ? await listFunding(s.actor, orgId) : null;
  return (
    <div className="max-w-5xl space-y-5">
      <p className="kicker">Suppliers &amp; funding / Simulation only</p>
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Supplier ratings &amp; funding <span className="ml-2 border border-[var(--warn-line)] bg-[var(--warn-bg)] px-2 py-0.5 align-middle text-[0.75rem] font-semibold tracking-[0.1em] text-[var(--warn-ink)]">SIMULATION</span></h1>
      <p className="rounded border border-[var(--warn-line)] bg-[var(--warn-bg)] p-3 text-sm text-[var(--warn-ink)]">{SIMULATION_NOTICE}</p>
      <section className={sec}><h2 className="mb-1 font-semibold">Supplier ratings (transparent, from your records)</h2>
        <p className="mb-2 text-xs text-[var(--muted)]">Method supplier-rating-v1: weighted factors below, 0–100 points → 1–5 stars. Not a credit rating. Every recalculation is kept as history.</p>
        {!ratings ? <p className="text-[var(--muted)]">Needs parties and purchases access.</p> : ratings.suppliers.length === 0 ? <p className="text-[var(--muted)]">No suppliers yet.</p> : (
          <ul className="space-y-3">{ratings.suppliers.map((sp) => {
            const hist = ratings.ratings.filter((r) => r.supplierId === sp.id), r = hist[0];
            const inp = (r?.inputs ?? {}) as { points?: number; sufficient?: boolean; note?: string };
            return (
              <li key={sp.id} className="border-t border-[var(--line)] pt-2">
                <div className="flex flex-wrap items-center justify-between gap-2"><b>{sp.name}</b><span>{r ? `${"★".repeat(r.score)}${"☆".repeat(5 - r.score)} · ${inp.points ?? "?"} points · ${shortDate(r.createdAt)}${inp.sufficient === false ? " · not enough data" : ""}` : "not rated"}</span>{can(s.actor, "parties:write", { orgId }) && <RateButton supplierId={sp.id} />}</div>
                {r && <details className="text-xs"><summary className="cursor-pointer text-[var(--muted)]">Inputs and calculation ({hist.length} in history) · source {r.dataSource} · {r.method}</summary>
                  <table className="mt-1 w-full text-left"><thead><tr><th>Factor</th><th>Weight</th><th>Score</th><th>Data</th></tr></thead><tbody>{(r.factors as Factor[]).map((f) => <tr key={f.factor}><td>{f.factor}</td><td>{f.weight}%</td><td>{f.score}</td><td>{f.detail}</td></tr>)}</tbody></table>
                  <p className="mt-1">{inp.note}</p>
                  <ul className="mt-1">{hist.slice(1, 6).map((h) => <li key={h.id}>{shortDate(h.createdAt)}: {h.score}★</li>)}</ul></details>}
              </li>
            );
          })}</ul>
        )}
      </section>
      <section className={sec}><h2 className="mb-1 font-semibold">Funding requests (simulated)</h2>
        {!on ? <p className="text-[var(--muted)]">Disabled. <code>FEATURE_FUNDING_ENABLED=false</code> (default). Enable only for demos; it remains a simulation.</p> : !funding ? <p className="text-[var(--muted)]">You do not have funding access.</p> : (
          <div className="space-y-3">
            {can(s.actor, "funding:write", { orgId }) && <FundingForm />}
            <ul className="space-y-2">{funding.requests.map((r) => <li key={r.id} className="border-t border-[var(--line)] pt-2"><div className="flex flex-wrap justify-between gap-2"><b>{r.title}</b><span>{inr(r.amountPaise)} · {humanize(r.status).replace("Sim ", "Simulated ")} · {shortDate(r.createdAt)}</span></div><p className="text-xs">{r.purpose}</p>{r.reviewNote && <p className="text-xs text-[var(--muted)]">Review: {r.reviewNote}</p>}<FundingRowActions id={r.id} status={r.status} canReview={can(s.actor, "funding:manage", { orgId })} /></li>)}</ul>
            {funding.ledger.length > 0 && <details className="text-xs"><summary className="cursor-pointer">Simulated ledger ({funding.ledger.length} entries, balanced)</summary><table className="mt-1 w-full text-left"><tbody>{funding.ledger.map((l) => <tr key={l.id}><td>{l.account}</td><td>{l.debitPaise ? `Dr ${inr(l.debitPaise)}` : ""}</td><td>{l.creditPaise ? `Cr ${inr(l.creditPaise)}` : ""}</td><td>{l.memo}</td></tr>)}</tbody></table></details>}
          </div>
        )}
      </section>
    </div>
  );
}
