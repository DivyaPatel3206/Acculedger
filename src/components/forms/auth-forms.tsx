"use client";
import Link from "next/link";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Field, selectCls } from "./field";
import { loginAction, registerAction, type FormState } from "@/server/auth/actions";

const init: FormState = {};
const Msg = ({ s }: { s: FormState }) =>
  s.error ? (
    <p role="alert" className="text-sm text-[var(--danger-ink)]">
      {s.error}
    </p>
  ) : null;

export function LoginForm() {
  const [s, action, pending] = useActionState(loginAction, init);
  return (
    <form action={action} className="space-y-4" noValidate>
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        errors={s.fieldErrors?.email}
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        errors={s.fieldErrors?.password}
      />
      <Msg s={s} />
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Signing in…" : "Sign in"}
      </Button>
      <p className="text-sm text-[var(--muted)]">
        New here?{" "}
        <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/register">
          Create an account
        </Link>
      </p>
    </form>
  );
}
const PERSONAS = [
  ["RETAILER", "Retailer: I buy and sell goods"],
  ["SUPPLIER", "Supplier: I supply to other businesses"],
  ["INDUSTRY", "Industry: I manufacture or run supplier-side operations"],
  ["CUSTOMER", "Customer: I want to see my own invoices and payments"],
  ["AUDITOR", "Auditor: I review businesses that grant me access"],
] as const;
export function RegisterForm() {
  const [s, action, pending] = useActionState(registerAction, init);
  return (
    <form action={action} className="space-y-4" noValidate>
      <Field label="Full name" name="name" autoComplete="name" errors={s.fieldErrors?.name} />
      <Field
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        errors={s.fieldErrors?.email}
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        hint="At least 10 characters with upper case, lower case and a number"
        errors={s.fieldErrors?.password}
      />
      <Field label="I am registering as" name="persona" errors={s.fieldErrors?.persona}>
        <select id="f-persona" name="persona" defaultValue="RETAILER" className={selectCls}>
          {PERSONAS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </Field>
      <Msg s={s} />
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Creating account…" : "Create account"}
      </Button>
      <p className="text-sm text-[var(--muted)]">
        Already registered?{" "}
        <Link className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href="/login">
          Sign in
        </Link>
      </p>
    </form>
  );
}
