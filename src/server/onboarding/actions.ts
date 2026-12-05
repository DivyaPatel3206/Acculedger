"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { db } from "@/server/db/client";
import { getCurrentActor } from "@/server/auth/session";
import { resolveActor } from "@/server/auth/actor";
import { createOrganization, ConflictError } from "@/server/services/organization.service";
import { ForbiddenError } from "@/server/security/permissions";
import { checkGstin, safeProvider } from "@/server/gstin/gstin.service";
import { guessFromGstin } from "@/lib/gstin-guess";
import { isPhoneEmail } from "@/lib/phone";
import { allowRequest } from "@/server/security/rate-limit";

/**
 * The first minute (design spec, Phase 3). Messages are keys in src/i18n/messages (onboarding.*).
 * Nothing here moves money, files anything or changes another business.
 */
export type LookupState = { error?: string; guess?: ReturnType<typeof guessFromGstin>; legalName?: string | null; tradeName?: string | null; registry?: "verified" | "test" | "not_checked" | "not_active" };
export type StartState = { error?: string; fieldErrors?: Record<string, string[]> };

export async function lookupGstinAction(_: LookupState, fd: FormData): Promise<LookupState> {
  const s = await getCurrentActor();
  if (!s) redirect("/login");
  const guess = guessFromGstin(String(fd.get("gstin") ?? ""));
  if (!guess) return { error: "onboarding.errors.gstinLength" };
  if (!guess.valid) return { error: "onboarding.errors.gstinCheck", guess };
  const p = safeProvider();
  // 10 registry look-ups an hour per person before a business exists, shared across every copy of the app (0018).
  if (!p || !(await allowRequest("gstin-lookup", s.user.id, 10, 3600))) return { guess, registry: "not_checked" };
  try {
    const r = await p.verify(guess.gstin);
    if (r.status !== "ACTIVE") return { guess, registry: "not_active", legalName: r.legalName, tradeName: r.tradeName };
    return { guess, legalName: r.legalName, tradeName: r.tradeName, registry: p.isMock ? "test" : "verified" };
  } catch {
    return { guess, registry: "not_checked" };
  }
}

const PERSONAS = ["RETAILER", "SUPPLIER", "INDUSTRY"] as const;
export async function startBusinessAction(_: StartState, fd: FormData): Promise<StartState> {
  const s = await getCurrentActor();
  if (!s) redirect("/login");
  if (s.actor.membership) redirect("/");
  let persona = s.actor.persona as string;
  // A phone sign-up starts as a least-privilege account; it chooses what the business does here, once, from an
  // allow-list that excludes ADMIN and AUDITOR. Email sign-ups chose this when they registered.
  if (persona === "CUSTOMER") {
    const want = String(fd.get("persona") ?? "");
    if (!isPhoneEmail(s.user.email) || !(PERSONAS as readonly string[]).includes(want)) return { error: "onboarding.errors.persona", fieldErrors: { persona: ["onboarding.errors.persona"] } };
    await db.user.update({ where: { id: s.user.id }, data: { persona: want as (typeof PERSONAS)[number] } });
    persona = want;
  }
  const get = (k: string) => { const v = fd.get(k); return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined; };
  const gstin = get("gstin")?.toUpperCase();
  const guess = gstin ? guessFromGstin(gstin) : null;
  const phone = (s.user as { phoneNumber?: string | null }).phoneNumber ?? null;
  const input = {
    legalName: get("legalName"), tradeName: get("tradeName"), businessType: get("businessType") ?? guess?.businessType ?? "OTHER",
    gstin, pan: guess?.valid ? guess.pan : undefined, stateCode: guess?.stateCode ?? get("stateCode"),
    addressLine1: get("addressLine1"), city: get("city"), pincode: get("pincode"),
    contactEmail: get("contactEmail") ?? (isPhoneEmail(s.user.email) ? undefined : s.user.email),
    contactPhone: (get("contactPhone") ?? phone ?? "").replace(/^\+91/, "").replace(/\D/g, "") || undefined,
  };
  let orgId: string;
  try {
    orgId = await createOrganization({ userId: s.user.id, persona: persona as "RETAILER" }, input);
  } catch (e) {
    if (e instanceof ZodError) return { error: "onboarding.errors.fields", fieldErrors: e.flatten().fieldErrors as Record<string, string[]> };
    if (e instanceof ConflictError || e instanceof ForbiddenError) return { error: "onboarding.errors.exists" };
    throw e;
  }
  // Record the business's own GSTIN check (stored with provider, time and result). Best effort: it never blocks set-up.
  if (gstin) {
    const actor = await resolveActor(s.user.id, orgId);
    if (actor) await checkGstin(actor, orgId, gstin, { subject: "OWN_PROFILE" }).catch(() => undefined);
  }
  redirect("/onboarding?step=bill");
}

/** Step 4 is optional: skipping remembers the choice so the step is not offered again. */
export async function skipBankAction() {
  (await cookies()).set("al-onb-bank", "skip", { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", httpOnly: true });
  redirect("/?welcome=1");
}
