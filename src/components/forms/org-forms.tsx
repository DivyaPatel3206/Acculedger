"use client";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, selectCls } from "./field";
import {
  createOrganizationAction,
  addMemberAction,
  changeRoleAction,
  type FormState,
} from "@/server/auth/actions";

const init: FormState = {};
const Msg = ({ s }: { s: FormState }) =>
  s.error ? (
    <p role="alert" className="text-sm text-[var(--danger-ink)]">
      {s.error}
    </p>
  ) : s.ok ? (
    <p role="status" className="text-sm text-[var(--ok-ink)]">
      {s.ok}
    </p>
  ) : null;
const TYPES = [
  "PROPRIETORSHIP",
  "PARTNERSHIP",
  "LLP",
  "PRIVATE_LIMITED",
  "PUBLIC_LIMITED",
  "OTHER",
];

export function OnboardingForm() {
  const [s, action, pending] = useActionState(createOrganizationAction, init);
  const e = s.fieldErrors ?? {};
  return (
    <form action={action} className="grid grid-cols-1 max-w-2xl gap-4 sm:grid-cols-2" noValidate>
      <Field label="Legal name" name="legalName" errors={e.legalName} />
      <Field label="Trade name (optional)" name="tradeName" errors={e.tradeName} />
      <Field label="Business type" name="businessType" errors={e.businessType}>
        <select id="f-businessType" name="businessType" className={selectCls}>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t.replaceAll("_", " ").toLowerCase()}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label="GST state code"
        name="stateCode"
        hint="Two digits, e.g. 24 for Gujarat"
        errors={e.stateCode}
      />
      <Field
        label="GSTIN (optional)"
        name="gstin"
        hint="Format is checked. It is not verified with the GST portal."
        errors={e.gstin}
      />
      <Field
        label="PAN (optional)"
        name="pan"
        hint="Stored encrypted. Shown masked."
        errors={e.pan}
      />
      <Field label="Address line 1" name="addressLine1" errors={e.addressLine1} />
      <Field label="Address line 2 (optional)" name="addressLine2" errors={e.addressLine2} />
      <Field label="City" name="city" errors={e.city} />
      <Field label="PIN code" name="pincode" errors={e.pincode} />
      <Field label="Business email" name="contactEmail" type="email" errors={e.contactEmail} />
      <Field label="Mobile number" name="contactPhone" type="tel" errors={e.contactPhone} />
      <div className="space-y-3 sm:col-span-2">
        <Msg s={s} />
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create business"}
        </Button>
      </div>
    </form>
  );
}
export function AddMemberForm() {
  const [s, action, pending] = useActionState(addMemberAction, init);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3" noValidate>
      <Field label="Member email" name="email" type="email" errors={s.fieldErrors?.email} />
      <Field label="Role" name="role">
        <select id="f-role" name="role" className={selectCls}>
          <option value="STAFF">Staff</option>
          <option value="ACCOUNTANT">Accountant</option>
        </select>
      </Field>
      <div className="pb-5">
        <Button type="submit" disabled={pending}>
          Add member
        </Button>
      </div>
      <div className="w-full">
        <Msg s={s} />
      </div>
    </form>
  );
}
export function RoleForm({ userId, role }: { userId: string; role: string }) {
  const [s, action, pending] = useActionState(changeRoleAction, init);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="userId" value={userId} />
      <label className="sr-only" htmlFor={`r-${userId}`}>
        Role
      </label>
      <select id={`r-${userId}`} name="role" defaultValue={role} className={selectCls + " w-auto"}>
        <option value="OWNER">Owner</option>
        <option value="ACCOUNTANT">Accountant</option>
        <option value="STAFF">Staff</option>
      </select>
      <Button type="submit" variant="ghost" disabled={pending}>
        Save
      </Button>
      <Msg s={s} />
    </form>
  );
}
