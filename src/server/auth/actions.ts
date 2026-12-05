"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { APIError } from "better-auth/api";
import {
  loginSchema,
  registerSchema,
  changePasswordSchema,
  BUSINESS_PERSONAS,
} from "@/lib/validation/schemas";
import { db } from "@/server/db/client";
import { auth } from "./auth";
import { getCurrentActor } from "./session";
import { createOrganization, ConflictError } from "@/server/services/organization.service";
import { addMember, changeMemberRole } from "@/server/services/organization.service";
import { ForbiddenError } from "@/server/security/permissions";
import { ZodError } from "zod";
import { indianMobile } from "@/lib/phone";
import { getSms } from "@/server/notifications/sms";

export type FormState = { error?: string; fieldErrors?: Record<string, string[]>; ok?: string };
const fields = (e: ZodError): FormState => ({
  error: "Check the highlighted fields",
  fieldErrors: e.flatten().fieldErrors as Record<string, string[]>,
});
const str = (fd: FormData) =>
  Object.fromEntries(
    [...fd.entries()].filter(([, v]) => typeof v === "string" && v !== ""),
  ) as Record<string, string>;

export async function registerAction(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = registerSchema.safeParse(str(fd));
  if (!parsed.success) return fields(parsed.error);
  const { name, email, password, persona } = parsed.data;
  try {
    await auth.api.signUpEmail({ body: { name, email, password } });
    // Persona is set server-side from an allow-list that excludes ADMIN.
    await db.user.update({ where: { email }, data: { persona } });
  } catch (e) {
    if (e instanceof APIError)
      return {
        error: "We could not create that account. If you already registered, sign in instead.",
      };
    throw e;
  }
  redirect((BUSINESS_PERSONAS as readonly string[]).includes(persona) ? "/onboarding" : "/");
}

export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse(str(fd));
  if (!parsed.success) return fields(parsed.error);
  try {
    await auth.api.signInEmail({ body: parsed.data });
  } catch (e) {
    if (e instanceof APIError) return { error: "Email or password is incorrect" }; // same message for both
    throw e;
  }
  redirect("/");
}

/** Phase 3, step 1 (messages are keys in src/i18n/messages): send a 6-digit code to an Indian mobile. Same answer whether or not the number has an account. */
export async function sendCodeAction(_: FormState, fd: FormData): Promise<FormState & { phone?: string }> {
  if (!getSms()) return { error: "signin.errors.noSms" };
  const phone = indianMobile(String(fd.get("phone") ?? ""));
  if (!phone) return { error: "signin.errors.badPhone", fieldErrors: { phone: ["signin.errors.badPhone"] } };
  try {
    await auth.api.sendPhoneNumberOTP({ body: { phoneNumber: phone } });
  } catch (e) {
    if (e instanceof APIError) return { error: "signin.errors.tooMany" };
    throw e;
  }
  return { ok: "signin.codeSent", phone };
}

/** Phase 3, step 1: check the code. A first sign-in creates the account; a new account goes on to set up the business. */
export async function verifyCodeAction(_: FormState, fd: FormData): Promise<FormState & { phone?: string }> {
  const phone = indianMobile(String(fd.get("phone") ?? ""));
  const code = String(fd.get("code") ?? "").replace(/\D/g, "");
  if (!phone) return { error: "signin.errors.startAgain" };
  if (code.length !== 6) return { error: "signin.errors.badCode", fieldErrors: { code: ["signin.errors.badCode"] }, phone };
  try {
    await auth.api.verifyPhoneNumber({ body: { phoneNumber: phone, code }, headers: await headers() });
  } catch (e) {
    if (e instanceof APIError) return { error: "signin.errors.wrongCode", phone };
    throw e;
  }
  // The new session cookie is set on this response; the onboarding page sends members straight to Home.
  redirect("/onboarding");
}

export async function logoutAction() {
  await auth.api.signOut({ headers: await headers() });
  redirect("/login");
}

export async function changePasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = changePasswordSchema.safeParse(str(fd));
  if (!parsed.success) return fields(parsed.error);
  try {
    await auth.api.changePassword({
      headers: await headers(),
      body: { ...parsed.data, revokeOtherSessions: true },
    });
    return { ok: "Password changed. Other sessions were signed out." };
  } catch (e) {
    if (e instanceof APIError) return { error: "Current password is incorrect" };
    throw e;
  }
}

export async function createOrganizationAction(_: FormState, fd: FormData): Promise<FormState> {
  const s = await getCurrentActor();
  if (!s) redirect("/login");
  try {
    await createOrganization({ userId: s.user.id, persona: s.actor.persona }, str(fd));
  } catch (e) {
    if (e instanceof ZodError) return fields(e);
    if (e instanceof ConflictError || e instanceof ForbiddenError) return { error: e.message };
    throw e;
  }
  redirect("/");
}

async function member(
  fn: typeof addMember | typeof changeMemberRole,
  fd: FormData,
): Promise<FormState> {
  const s = await getCurrentActor();
  if (!s?.actor.membership) redirect("/login");
  try {
    await fn(s.actor, s.actor.membership.orgId, str(fd));
    return { ok: "Saved" };
  } catch (e) {
    if (e instanceof ZodError) return fields(e);
    if (e instanceof ConflictError || e instanceof ForbiddenError) return { error: e.message };
    throw e;
  }
}
export const addMemberAction = async (_: FormState, fd: FormData) => member(addMember, fd);
export const changeRoleAction = async (_: FormState, fd: FormData) => member(changeMemberRole, fd);
