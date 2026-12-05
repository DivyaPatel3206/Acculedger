"use server";
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { closeListing, commitToListing, createFundingRequest, createListing, publishListing, rateSupplierNow, reviewFundingRequest, runMockKyb, submitFundingRequest } from "./funding.service";

type Res = { ok: boolean; message?: string };
async function ctx() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("org");
  return { actor: s.actor, orgId };
}
function fail(e: unknown): Res {
  if (e instanceof ForbiddenError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: "Some fields are missing or invalid." };
  const m = (e as Error).message ?? "";
  if (/listing is not open|own listing|within limits|only business members/.test(m)) return { ok: false, message: m.replace(/^.*?ERROR:\s*/, "") };
  console.error("funding action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
const uuid = z.string().uuid();
const paise = z.string().regex(/^\d{1,13}$/).transform((s) => BigInt(s));
const done = (m: string, path: string) => { revalidatePath(path); return { ok: true, message: m }; };

export async function rateSupplierAction(supplierId: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); const r = await rateSupplierNow(actor, orgId, uuid.parse(supplierId)); return done(`Rated ${r.score}★ (simulated, from your records).`, "/funding"); } catch (e) { return fail(e); }
}
export async function createFundingAction(i: { title: string; amountPaise: string; purpose: string }): Promise<Res> {
  try { const { actor, orgId } = await ctx(); const p = z.object({ title: z.string().max(120), amountPaise: paise, purpose: z.string().max(2000) }).parse(i); await createFundingRequest(actor, orgId, p); return done("Draft funding request saved (simulation).", "/funding"); } catch (e) { return fail(e); }
}
export async function submitFundingAction(id: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); await submitFundingRequest(actor, orgId, uuid.parse(id)); return done("Submitted for simulated review.", "/funding"); } catch (e) { return fail(e); }
}
export async function reviewFundingAction(id: string, decision: string, note: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); await reviewFundingRequest(actor, orgId, uuid.parse(id), { decision: z.enum(["SIM_APPROVED", "SIM_REJECTED"]).parse(decision), note: z.string().max(2000).parse(note) }); return done("Decision recorded (simulation — no funds move).", "/funding"); } catch (e) { return fail(e); }
}
export async function createListingAction(i: { title: string; description: string; targetPaise: string; minCommitmentPaise: string; riskDisclosure: string; closesOn: string }): Promise<Res> {
  try {
    const { actor, orgId } = await ctx();
    const p = z.object({ title: z.string().max(120), description: z.string().max(4000), targetPaise: paise, minCommitmentPaise: paise, riskDisclosure: z.string().max(4000), closesOn: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/) }).parse(i);
    await createListing(actor, orgId, { ...p, closesOn: p.closesOn || null });
    return done("Draft listing saved (simulation).", "/investments");
  } catch (e) { return fail(e); }
}
export async function mockKybAction(id: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); const r = await runMockKyb(actor, orgId, uuid.parse(id)); return done(`${r.status === "MOCK_PASSED" ? "Mock check passed" : "Mock check failed"} — this is NOT KYC/KYB.`, "/investments"); } catch (e) { return fail(e); }
}
export async function publishListingAction(id: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); await publishListing(actor, orgId, uuid.parse(id)); return done("Published to the simulated marketplace.", "/investments"); } catch (e) { return fail(e); }
}
export async function closeListingAction(id: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); await closeListing(actor, orgId, uuid.parse(id)); return done("Listing closed.", "/investments"); } catch (e) { return fail(e); }
}
export async function commitAction(i: { opportunityId: string; kind: string; amountPaise: string; riskAcknowledged: boolean; idempotencyKey: string }): Promise<Res> {
  try {
    const { actor, orgId } = await ctx();
    const p = z.object({ opportunityId: uuid, kind: z.enum(["INTEREST", "COMMITMENT"]), amountPaise: z.string().regex(/^\d{0,13}$/), riskAcknowledged: z.boolean(), idempotencyKey: z.string().min(8).max(80) }).parse(i);
    await commitToListing(actor, orgId, { ...p, amountPaise: p.amountPaise ? BigInt(p.amountPaise) : null });
    return done(p.kind === "INTEREST" ? "Interest recorded (simulation)." : "Simulated commitment recorded — no money moved and nothing was purchased.", "/investments");
  } catch (e) { return fail(e); }
}
