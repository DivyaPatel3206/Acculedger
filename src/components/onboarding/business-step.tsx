"use client";
import { useActionState, useEffect, useState } from "react";
import { BadgeCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { lookupGstinAction, startBusinessAction, type LookupState, type StartState } from "@/server/onboarding/actions";
import { useT } from "@/i18n/client";
import { cn } from "@/lib/utils";

/**
 * Step 2 of the first minute (design spec): type the GSTIN and the business name, state, type and PAN fill themselves.
 * What is left is where the business is (address, city, PIN) and how to reach it. Everything stays editable.
 */
const input = "block h-12 w-full rounded-lg border border-[var(--line-strong)] bg-[var(--surface-0)] px-3 text-[1rem]";
const label = "mb-1 block text-[0.875rem] font-medium";
const TYPES = ["PROPRIETORSHIP", "PARTNERSHIP", "LLP", "PRIVATE_LIMITED", "PUBLIC_LIMITED", "OTHER"] as const;

export function BusinessStep({ askPersona, askEmail, askPhone, initialGstin }: { askPersona: boolean; askEmail: boolean; askPhone: boolean; initialGstin: string }) {
  const t = useT();
  const [look, lookup, looking] = useActionState<LookupState, FormData>(lookupGstinAction, {});
  const [start, submit, starting] = useActionState<StartState, FormData>(startBusinessAction, {});
  const [f, setF] = useState({ gstin: initialGstin, legalName: "", businessType: "OTHER", stateCode: "" });
  useEffect(() => {
    if (!look.guess) return;
    setF((x) => ({ ...x, gstin: look.guess!.gstin, stateCode: look.guess!.stateCode, businessType: look.guess!.businessType, legalName: look.legalName ?? look.tradeName ?? x.legalName }));
  }, [look]);
  const fe = start.fieldErrors ?? {};
  const err = (k: string) => fe[k]?.[0] ? <p className="mt-1 text-[0.8125rem] text-[var(--danger)]">{t(fe[k][0])}</p> : null;
  const filled = !!look.guess?.valid;

  return (
    <form action={submit} className="space-y-5" noValidate>
      <div>
        <label className={label} htmlFor="gstin">{t("onboarding.gstinLabel")}</label>
        <div className="flex gap-2">
          <input id="gstin" name="gstin" className={cn(input, "font-mono uppercase tracking-wide")} maxLength={15} autoCapitalize="characters" spellCheck={false}
            value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase() })} placeholder="24ABCDE1234F1Z5" />
          <Button type="submit" variant="secondary" size="lg" formAction={lookup} formNoValidate className="whitespace-nowrap" disabled={looking || f.gstin.trim().length < 15}>{looking ? t("onboarding.checking") : t("onboarding.fill")}</Button>
        </div>
        <p className="mt-1 text-[0.8125rem] text-[var(--muted)]">{t("onboarding.gstinHint")}</p>
        {look.error && <p role="alert" className="mt-1 text-[0.875rem] text-[var(--danger)]">{t(look.error)}</p>}
        {filled && (
          <p role="status" className="al-rise mt-2 flex items-start gap-2 rounded-lg bg-[var(--ok-bg)] p-3 text-[0.875rem] text-[var(--ink)]">
            <BadgeCheck size={18} className="mt-0.5 shrink-0 text-[var(--ok)]" aria-hidden />
            <span>{t("onboarding.filled", { state: look.guess!.stateName ?? look.guess!.stateCode, holder: look.guess!.holder })}{" "}
              <span className="text-[var(--ink-2)]">{t(`onboarding.registry.${look.registry ?? "not_checked"}`)}</span></span>
          </p>
        )}
      </div>

      {askPersona && (
        <fieldset>
          <legend className={label}>{t("onboarding.personaLabel")}</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(["RETAILER", "SUPPLIER", "INDUSTRY"] as const).map((p) => (
              <label key={p} className="flex min-h-12 cursor-pointer items-center gap-2 rounded-lg border border-[var(--line-strong)] px-3 has-[:checked]:border-[var(--brand)] has-[:checked]:bg-[var(--brand-soft)]">
                <input type="radio" name="persona" value={p} required /> <span className="text-[0.9375rem]">{t(`onboarding.persona.${p}`)}</span>
              </label>
            ))}
          </div>
          {err("persona")}
        </fieldset>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={label} htmlFor="legalName">{t("onboarding.legalName")}</label>
          <input id="legalName" name="legalName" className={input} value={f.legalName} onChange={(e) => setF({ ...f, legalName: e.target.value })} autoComplete="organization" />
          {err("legalName")}
        </div>
        <div>
          <label className={label} htmlFor="businessType">{t("onboarding.businessType")}</label>
          <select id="businessType" name="businessType" className={input} value={f.businessType} onChange={(e) => setF({ ...f, businessType: e.target.value })}>
            {TYPES.map((x) => <option key={x} value={x}>{t(`onboarding.type.${x}`)}</option>)}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="stateCode">{t("onboarding.state")}</label>
          <input id="stateCode" name="stateCode" className={input} inputMode="numeric" maxLength={2} value={f.stateCode} onChange={(e) => setF({ ...f, stateCode: e.target.value })} readOnly={filled} aria-describedby="state-hint" />
          <p id="state-hint" className="mt-1 text-[0.75rem] text-[var(--muted)]">{filled ? (look.guess!.stateName ?? "") : t("onboarding.stateHint")}</p>
          {err("stateCode")}
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor="addressLine1">{t("onboarding.address")}</label>
          <input id="addressLine1" name="addressLine1" className={input} autoComplete="address-line1" />
          {err("addressLine1")}
        </div>
        <div>
          <label className={label} htmlFor="city">{t("onboarding.city")}</label>
          <input id="city" name="city" className={input} autoComplete="address-level2" />
          {err("city")}
        </div>
        <div>
          <label className={label} htmlFor="pincode">{t("onboarding.pin")}</label>
          <input id="pincode" name="pincode" className={input} inputMode="numeric" maxLength={6} autoComplete="postal-code" />
          {err("pincode")}
        </div>
        {askEmail && (
          <div>
            <label className={label} htmlFor="contactEmail">{t("onboarding.email")}</label>
            <input id="contactEmail" name="contactEmail" type="email" className={input} autoComplete="email" />
            {err("contactEmail")}
          </div>
        )}
        {askPhone && (
          <div>
            <label className={label} htmlFor="contactPhone">{t("onboarding.mobile")}</label>
            <input id="contactPhone" name="contactPhone" type="tel" className={input} inputMode="numeric" maxLength={10} autoComplete="tel-national" />
            {err("contactPhone")}
          </div>
        )}
      </div>
      {start.error && <p role="alert" className="text-[0.875rem] text-[var(--danger)]">{t(start.error)}</p>}
      <Button type="submit" size="lg" block disabled={starting}>{starting ? t("onboarding.saving") : t("onboarding.continue")}</Button>
      <p className="text-[0.8125rem] text-[var(--muted)]">{t("onboarding.ownerNote")}</p>
    </form>
  );
}
