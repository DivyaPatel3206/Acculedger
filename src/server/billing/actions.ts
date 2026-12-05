"use server";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { RuleError } from "@/server/db/pg-errors";
import { createBillLink, respondBillLink, revokeBillLink } from "./bill-link.service";
import { TOKEN_RE } from "@/lib/bill-snapshot";
import { allowRequest } from "@/server/security/rate-limit";
import { clientIp } from "@/server/security/rate-limit-key";

async function ctx() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("sales:write");
  return { actor: s.actor, orgId };
}
const fail = (e: unknown) => {
  if (e instanceof ForbiddenError) return { ok: false as const, message: "Your role cannot share bills." };
  if (e instanceof RuleError) return { ok: false as const, message: e.message };
  throw e;
};

/** Seller: make a link. The full address is returned once; only its fingerprint is stored. */
export async function createBillLinkAction(invoiceId: string) {
  try {
    const { actor, orgId } = await ctx();
    const r = await createBillLink(actor, orgId, invoiceId);
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
    const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
    revalidatePath(`/passport/${invoiceId}`);
    return { ok: true as const, url: `${proto}://${host}/b/${r.token}`, expiresAt: r.expiresAt.toISOString() };
  } catch (e) { return fail(e); }
}
export async function revokeBillLinkAction(linkId: string, invoiceId: string) {
  try {
    const { actor, orgId } = await ctx();
    const ok = await revokeBillLink(actor, orgId, linkId);
    revalidatePath(`/passport/${invoiceId}`);
    return ok ? { ok: true as const, message: "The link no longer opens." } : { ok: false as const, message: "That link was already turned off." };
  } catch (e) { return fail(e); }
}

/** Buyer (no account): "This is right" or "Something's wrong". Changes nothing in anyone's books. */
export async function answerBillAction(token: string, response: "ACCEPTED" | "PROBLEM", note: string | null) {
  if (!TOKEN_RE.test(token) || !["ACCEPTED", "PROBLEM"].includes(response)) return { ok: false as const, reason: "not_found" };
  const h = await headers();
  // 20 answers an hour per address, shared across every copy of the app (migration 0018).
  if (!(await allowRequest("bill-answer", clientIp(h.get("x-forwarded-for")), 20, 3600))) return { ok: false as const, reason: "busy" };
  const r = await respondBillLink(token, response, note ? note.slice(0, 500) : null);
  return r;
}
