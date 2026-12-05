"use server";
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { clearHistory, deleteThread, getSourcePreview, getThread } from "./assistant.service";
import { reindexOrganization } from "./ingest.service";
import { decideRecommendation, generateRecommendations, runForecast, FORECAST_METRICS, type ForecastMetric } from "@/server/analytics/analytics.service";

type Fail = { ok: false; message: string };
async function org() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("org");
  return { actor: s.actor, orgId };
}
function fail(e: unknown): Fail {
  if (e instanceof ForbiddenError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: "Some fields are missing or invalid." };
  console.error("assistant/insights action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
const uuid = z.string().uuid();
const jsonSafe = <T,>(v: T): T => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

export async function loadThreadAction(id: string) {
  try { const { actor, orgId } = await org(); return { ok: true as const, thread: jsonSafe(await getThread(actor, orgId, uuid.parse(id))) }; } catch (e) { return fail(e); }
}
export async function deleteThreadAction(id: string) {
  try { const { actor, orgId } = await org(); await deleteThread(actor, orgId, uuid.parse(id)); revalidatePath("/assistant"); return { ok: true as const, message: "Conversation deleted." }; } catch (e) { return fail(e); }
}
export async function clearHistoryAction() {
  try { const { actor, orgId } = await org(); const r = await clearHistory(actor, orgId); revalidatePath("/assistant"); return { ok: true as const, message: `${r.deleted} conversations deleted.` }; } catch (e) { return fail(e); }
}
export async function sourcePreviewAction(documentId: string) {
  try { const { actor, orgId } = await org(); return { ok: true as const, source: jsonSafe(await getSourcePreview(actor, orgId, uuid.parse(documentId))) }; } catch (e) { return fail(e); }
}
export async function reindexAction() {
  try {
    const { actor, orgId } = await org();
    const r = await reindexOrganization(actor, orgId);
    revalidatePath("/assistant");
    return { ok: true as const, message: `Index refreshed: ${r.DONE ?? 0} updated, ${r.UNCHANGED ?? 0} unchanged, ${r.SKIPPED ?? 0} without text${r.failed ? `, ${r.failed} failed` : ""}.` };
  } catch (e) { return fail(e); }
}
export async function runForecastAction(metric: string, horizon: number) {
  try {
    const { actor, orgId } = await org();
    const m = z.enum(FORECAST_METRICS as [ForecastMetric, ...ForecastMetric[]]).parse(metric);
    const f = await runForecast(actor, orgId, m, z.number().int().min(1).max(12).parse(horizon));
    revalidatePath("/insights");
    return { ok: true as const, message: f.status === "OK" ? "Forecast updated." : "Not enough history for a forecast yet." };
  } catch (e) { return fail(e); }
}
export async function generateRecommendationsAction(range: { preset?: string; from?: string; to?: string }) {
  try {
    const { actor, orgId } = await org();
    const r = await generateRecommendations(actor, orgId, z.object({ preset: z.string().max(10).optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional() }).parse(range));
    revalidatePath("/insights");
    return { ok: true as const, message: r.total ? `${r.created} new, ${r.updated} refreshed.` : "No recommendation applies to this period." };
  } catch (e) { return fail(e); }
}
export async function decideRecommendationAction(id: string, decision: "ACKNOWLEDGED" | "DISMISSED") {
  try {
    const { actor, orgId } = await org();
    await decideRecommendation(actor, orgId, uuid.parse(id), z.enum(["ACKNOWLEDGED", "DISMISSED"]).parse(decision));
    revalidatePath("/insights");
    return { ok: true as const, message: decision === "ACKNOWLEDGED" ? "Marked as acknowledged. Any action is up to you." : "Dismissed." };
  } catch (e) { return fail(e); }
}
