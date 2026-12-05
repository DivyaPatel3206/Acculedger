"use server";
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { NotFoundDbError } from "@/server/db/pg-errors";
import { ConflictError } from "@/server/services/organization.service";
import { grantEngagement, revokeEngagement } from "@/server/services/engagement.service";

type Res = { ok: boolean; message?: string };
async function ctx() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("org");
  return { actor: s.actor, orgId };
}
function fail(e: unknown): Res {
  if (e instanceof ForbiddenError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof ConflictError) return { ok: false, message: e.message };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof ZodError) return { ok: false, message: e.issues[0]?.message ?? "Some fields are invalid." };
  console.error("engagement action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
export async function grantEngagementAction(i: { email: string; periodStart: string; periodEnd: string; scopes: string[] }): Promise<Res> {
  try { const { actor, orgId } = await ctx(); await grantEngagement(actor, orgId, i); revalidatePath("/admin"); return { ok: true, message: "Engagement granted (read-only, time-boxed)." }; } catch (e) { return fail(e); }
}
export async function revokeEngagementAction(id: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); await revokeEngagement(actor, orgId, z.string().uuid().parse(id)); revalidatePath("/admin"); return { ok: true, message: "Engagement revoked." }; } catch (e) { return fail(e); }
}
