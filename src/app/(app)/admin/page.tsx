import { CircleCheck, CircleMinus } from "lucide-react";
import { AddMemberForm, RoleForm } from "@/components/forms/org-forms";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { getBusinessProfile } from "@/server/services/business-profile.service";
import { listMembers } from "@/server/services/organization.service";
import { listEngagements } from "@/server/services/engagement.service";
import { AUDITABLE } from "@/server/security/permissions";
import { GrantEngagementForm, RevokeEngagementButton } from "@/components/audit/engagement-forms";
import { AutomationSettingsForm } from "@/components/forms/automation-forms";
import { getAutomationSettings } from "@/server/automation/automation.service";
import { getReminderSettings } from "@/server/reminders/reminder.service";
import { listConnections } from "@/server/automation/bank-connection.service";
import { SummaryCard } from "@/components/ui/card";
import { StatusPill } from "@/components/ui/status";
import { Layer, Needs, Numbers, PageHeader, type Need } from "@/components/page-layout";
import { automationSentences } from "@/lib/automation-sentences";
import { getEnv } from "@/lib/env";
import { LanguageSwitch } from "@/components/language-switch";
import { getLocale, getT } from "@/i18n/server";
import { shortDate } from "@/lib/format";

/**
 * Settings (design spec): who is in the team and what is automated → auditor access waiting or ending, an unverified
 * business → business profile, automation rules as plain sentences with their switches, members, auditors.
 */
const card = "rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 md:p-6";

export default async function AdminPage() {
  const s = await getCurrentActor();
  const m = s?.actor.membership;
  if (!s || !m) return <PageHeader title="Settings" sub="Settings are for members of a business. Platform administration is not built yet." />;
  const orgId = m.orgId;
  const may = (p: Parameters<typeof can>[1]) => can(s.actor, p, { orgId });
  const [profile, members, engagements, automation, reminders, connections] = await Promise.all([
    may("business_profile:read") ? getBusinessProfile(s.actor, orgId) : null,
    may("members:read") ? listMembers(s.actor, orgId) : null,
    may("audit_engagements:read") ? listEngagements(s.actor, orgId) : null,
    may("documents:read") ? getAutomationSettings(s.actor, orgId) : null,
    may("receivables:read") ? getReminderSettings(s.actor, orgId) : null,
    may("payments:read") ? listConnections(s.actor, orgId) : null,
  ]);
  const manage = may("members:manage"), manageEng = may("audit_engagements:manage");
  const [locale, t] = await Promise.all([getLocale(), getT()]);
  const env = getEnv();
  const sentences = automation ? automationSentences({
    ...automation,
    reminders: reminders ? { enabled: reminders.enabled, daysBefore: reminders.daysBefore, onDueDate: reminders.onDueDate, overdueEveryDays: reminders.overdueEveryDays, whatsappEnabled: reminders.whatsappEnabled } : null,
    bankConnected: !!connections?.some((c) => c.status === "ACTIVE"),
  }) : [];
  const active = engagements?.filter((e) => e.status === "ACTIVE") ?? [], pending = engagements?.filter((e) => e.status === "PENDING") ?? [];
  const n = (k: number, o: string, mm = `${o}s`) => `${k} ${k === 1 ? o : mm}`;

  const needs: Need[] = [];
  if (pending.length) needs.push({ tone: "warn", title: `${n(pending.length, "auditor")} waiting for access`, line: pending.map((e) => e.auditor?.email ?? "unknown").slice(0, 2).join(", "), href: "#eng", action: "Review access" });
  if (profile && profile.verification.state !== "PROVIDER_VERIFIED") needs.push({ tone: "warn", title: "Your GSTIN is not verified", line: `${profile.verification.label}. Buyers see whether your business is verified.`, href: "/parties", action: "Check GSTIN" });
  if (active.length) needs.push({ tone: "warn", title: `${n(active.length, "auditor")} can read your books`, line: "Read-only, for the period and scopes you chose. Remove access when the audit ends.", href: "#eng", action: "See auditors" });

  return (
    <div className="space-y-8">
      <PageHeader kicker="Administration / Settings" title="Settings" sub="Your team, your business and what AccuLedger does for you." action={<LanguageSwitch current={locale} label={t("lang.label")} />} />

      <Layer id="Where you stand">
        <Numbers>
          <SummaryCard label="Team" value={members ? String(members.length) : "—"} context={members ? `${members.filter((x) => x.role === "OWNER").length} owner${members.filter((x) => x.role === "OWNER").length === 1 ? "" : "s"}, ${members.length - members.filter((x) => x.role === "OWNER").length} other${members.length - members.filter((x) => x.role === "OWNER").length === 1 ? "" : "s"}` : "Your role does not include the team."} href={members ? "#mem" : undefined} linkLabel="See the team" />
          <SummaryCard label="Automated" value={automation ? `${sentences.filter((x) => x.on).length} of ${sentences.length}` : "—"} context="Things AccuLedger does for you, under your rules." href={automation ? "#auto" : undefined} linkLabel="See the rules" />
          <SummaryCard label="Auditor access" value={engagements ? String(active.length) : "—"} context={engagements ? (active.length ? "Read-only, every access logged." : "No auditor can see your books.") : "Your role does not include auditors."} href={engagements ? "#eng" : undefined} linkLabel="See auditors" />
        </Numbers>
      </Layer>

      <Layer id="needs-h" title="What needs you">
        <Needs needs={needs} clearLine="No auditor is waiting, and your business is verified." />
      </Layer>

      {automation && (
        <Layer id="auto" title="What is automated" sub="Each rule in a sentence. Anything outside a rule waits for a person; filing GST, sending money and settling disputes always do.">
          <ul className="space-y-2">{sentences.map((x) => (
            <li key={x.text} className={`${card} flex items-start gap-3 !p-4`}>
              {x.on ? <CircleCheck size={20} className="mt-0.5 shrink-0 text-[var(--ok)]" aria-hidden /> : <CircleMinus size={20} className="mt-0.5 shrink-0 text-[var(--muted)]" aria-hidden />}
              <p className="min-w-0 flex-1 text-[0.9375rem]">{x.text}</p>
              <StatusPill tone={x.on ? "ok" : "neutral"}>{x.on ? "On" : "Off"}</StatusPill>
            </li>
          ))}</ul>
          <details className={card}>
            <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium text-[var(--brand)]">Change the rules</summary>
            <div className="pt-3">
              <AutomationSettingsForm
                initial={{ autoConfirmEnabled: automation.autoConfirmEnabled, maxRupees: Number(automation.autoConfirmMaxPaise / 100n), minConfidencePct: Math.round(automation.autoConfirmMinConfidence * 100), inboxEnabled: automation.inboxEnabled, autoAcceptShared: automation.autoAcceptShared, acceptMaxRupees: Number(automation.autoAcceptMaxPaise / 100n), acceptMinHistory: automation.autoAcceptMinHistory }}
                canEdit={may("business_profile:write")}
                inboxAddress={automation.inboxAddress}
                inboxAvailable={env.INBOUND_EMAIL_PROVIDER !== "none" && !!env.INBOUND_EMAIL_DOMAIN}
              />
              <p className="mt-3 text-[0.8125rem] text-[var(--muted)]">Reminders are set on <a className="font-medium text-[var(--brand)]" href="/payments/reminders">Payment reminders</a>; the bank connection on <a className="font-medium text-[var(--brand)]" href="/payments/bank-statement">Passbook check</a>.</p>
            </div>
          </details>
        </Layer>
      )}

      {profile && (
        <Layer id="bp" title="Business profile">
          <dl className={`${card} grid gap-x-6 gap-y-3 text-[0.875rem] sm:grid-cols-2`}>
            <div><dt className="text-[var(--muted)]">Business ID</dt><dd>{profile.internalBusinessId}</dd></div>
            <div><dt className="text-[var(--muted)]">Legal name</dt><dd>{profile.legalName}</dd></div>
            <div><dt className="text-[var(--muted)]">GSTIN</dt><dd>{profile.gstin ?? "Not given"}</dd></div>
            {"panMasked" in profile && <div><dt className="text-[var(--muted)]">PAN</dt><dd>{profile.panMasked}</dd></div>}
            <div><dt className="text-[var(--muted)]">Verification</dt><dd><StatusPill tone={profile.verification.state === "PROVIDER_VERIFIED" ? "ok" : "warn"}>{profile.verification.label}</StatusPill></dd></div>
          </dl>
        </Layer>
      )}

      <Layer id="mem" title="Team">
        {members ? (
          <>
            <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-0)] text-[0.875rem]">
              {members.map((x) => (
                <li key={x.userId} className="flex flex-wrap items-center justify-between gap-2 p-4">
                  <span className="min-w-0"><span className="font-medium">{x.name}</span><span className="block text-[0.8125rem] text-[var(--muted)]">{x.email}</span></span>
                  {manage && x.userId !== s.user.id ? <RoleForm userId={x.userId} role={x.role} /> : <StatusPill tone="neutral">{x.role.toLowerCase()}</StatusPill>}
                </li>
              ))}
            </ul>
            {manage && <div className={card}><h3 className="mb-2 font-semibold">Add someone</h3><AddMemberForm /></div>}
          </>
        ) : <p className="text-[0.875rem] text-[var(--muted)]">Your role does not include the team.</p>}
      </Layer>

      {engagements && (
        <Layer id="eng" title="Auditors" sub="An auditor gets read-only access for a period and the parts you choose. They never see PAN, bank details or the team, and every access is logged.">
          <ul className="divide-y divide-[var(--line)] rounded-xl border border-[var(--line)] bg-[var(--surface-0)] text-[0.875rem]">
            {engagements.length === 0 && <li className="p-4 text-[var(--muted)]">No auditors.</li>}
            {engagements.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
                <span className="min-w-0"><span className="font-medium">{e.auditor?.email ?? "unknown auditor"}</span>
                  <span className="block text-[0.8125rem] text-[var(--muted)]">Books from {shortDate(e.periodStart)} to {shortDate(e.periodEnd)} · {e.scopes.join(", ")}</span></span>
                <span className="flex items-center gap-2"><StatusPill tone={e.status === "ACTIVE" ? "brand" : e.status === "PENDING" ? "warn" : "neutral"}>{e.status.toLowerCase()}</StatusPill>{manageEng && e.status === "ACTIVE" && <RevokeEngagementButton id={e.id} />}</span>
              </li>
            ))}
          </ul>
          {manageEng && <div className={card}><h3 className="mb-2 font-semibold">Give an auditor access</h3><GrantEngagementForm scopes={[...AUDITABLE]} /></div>}
        </Layer>
      )}
    </div>
  );
}
