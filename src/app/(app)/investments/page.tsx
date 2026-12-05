import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { getEnv } from "@/lib/env";
import { listMarketplace } from "@/server/funding/funding.service";
import { progress, SIMULATION_NOTICE } from "@/server/funding/simulation";
import { CommitForm, ListingForm, OwnListingActions } from "@/components/forms/sim-forms";
import { humanize, inr, shortDate } from "@/lib/format";

const sec = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm";

export default async function InvestmentsPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return <p>Business members only.</p>;
  const on = getEnv().FEATURE_INVESTMENT_ENABLED;
  const head = (
    <>
      <p className="kicker">Investments / Simulation only</p>
      <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Investment opportunities <span className="ml-2 border border-[var(--warn-line)] bg-[var(--warn-bg)] px-2 py-0.5 align-middle text-[0.75rem] font-semibold tracking-[0.1em] text-[var(--warn-ink)]">SIMULATION</span></h1>
      <p className="rounded border border-[var(--warn-line)] bg-[var(--warn-bg)] p-3 text-sm text-[var(--warn-ink)]">{SIMULATION_NOTICE} Listings are not securities offerings, commitments are not purchases, and the KYB check is a labelled mock.</p>
    </>
  );
  if (!on) return <div className="max-w-5xl space-y-4">{head}<p className={sec}>Disabled. <code>FEATURE_INVESTMENT_ENABLED=false</code> (default).</p></div>;
  if (!can(s.actor, "investments:read", { orgId })) return <div className="max-w-5xl space-y-4">{head}<p className={sec}>You do not have access.</p></div>;
  const m = await listMarketplace(s.actor, orgId);
  const manage = can(s.actor, "investments:manage", { orgId });
  return (
    <div className="max-w-5xl space-y-5">
      {head}
      {manage && <section className={sec}><h2 className="mb-2 font-semibold">New listing (draft)</h2><ListingForm /></section>}
      <section className="space-y-3"><h2 className="font-semibold">Listings</h2>
        {m.listings.length === 0 && <p className={sec}>No listings.</p>}
        {m.listings.map((l) => {
          const committed = l.progress?.committedPaise ?? 0n, pct = progress(committed, l.targetAmountPaise);
          return (
            <article key={l.id} className={sec}>
              <div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{l.title}</h3><span className="text-xs">{l.own ? "Your listing · " : ""}{l.publishedAt ? `published ${shortDate(l.publishedAt)}` : "draft (private)"} · {humanize(l.status)}{l.closesOn ? ` · closes ${shortDate(l.closesOn)}` : ""}</span></div>
              <p className="my-1">{l.description}</p>
              <p className="text-xs">Target {inr(l.targetAmountPaise)} (simulated) · minimum {inr(l.minCommitmentPaise)} · KYB: {l.kybStatus === "NOT_CHECKED" ? "not checked" : `${humanize(l.kybStatus)} (mock adapter — not KYB)`}</p>
              {l.progress && (
                <div className="my-2" title={`${pct}% of target (simulated)`}>
                  <div className="h-2 rounded bg-[var(--surface)]"><div className="h-2 rounded" style={{ width: `${pct}%`, background: "var(--chart-1)" }} /></div>
                  <p className="text-xs text-[var(--muted)]">Simulated progress: {inr(committed)} pledged by {String(l.progress.commitments)} simulated commitments ({pct}%) · {String(l.progress.interests)} expressions of interest. No money has been collected.</p>
                </div>
              )}
              <details className="text-xs"><summary className="cursor-pointer">Risk disclosure</summary><p className="mt-1 whitespace-pre-wrap">{l.riskDisclosure || "—"}</p></details>
              {l.own && manage && <div className="mt-2"><OwnListingActions id={l.id} kyb={l.kybStatus} published={!!l.publishedAt} status={l.status} /></div>}
              {!l.own && l.publishedAt && l.status === "SUBMITTED" && <div className="mt-2 border-t border-[var(--line)] pt-2"><CommitForm opportunityId={l.id} disclosure={l.riskDisclosure} /></div>}
            </article>
          );
        })}
      </section>
      {m.mine.length > 0 && <section className={sec}><h2 className="mb-1 font-semibold">My simulated interest and commitments</h2><ul className="text-xs">{m.mine.map((x) => <li key={x.id}>{humanize(x.kind)} · {x.kind === "COMMITMENT" ? inr(x.amountPaise) : "—"} · {shortDate(x.createdAt)}</li>)}</ul></section>}
      {m.ledger.length > 0 && <section className={sec}><h2 className="mb-1 font-semibold">Simulated ledger (your listings)</h2><table className="w-full text-left text-xs"><tbody>{m.ledger.map((l) => <tr key={l.id}><td>{l.account}</td><td>{l.debitPaise ? `Dr ${inr(l.debitPaise)}` : ""}</td><td>{l.creditPaise ? `Cr ${inr(l.creditPaise)}` : ""}</td><td>{l.memo}</td></tr>)}</tbody></table></section>}
    </div>
  );
}
