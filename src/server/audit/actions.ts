"use server";
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { orgOf } from "@/server/auth/scope";
import { ForbiddenError } from "@/server/security/permissions";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { changeAlertStatus, commentOnAlert, runScan, saveRuleSetting } from "./audit.service";
import { explainAlert } from "./ai-auditor.service";
import { createIntegrityBatch, verifyAuditChain } from "@/server/integrity/integrity.service";

type Res = { ok: boolean; message?: string };
async function ctx() {
  const s = await getCurrentActor();
  const orgId = s ? orgOf(s.actor) : null;
  if (!s || !orgId) throw new ForbiddenError("org");
  return { actor: s.actor, orgId };
}
function fail(e: unknown): Res {
  if (e instanceof ForbiddenError) return { ok: false, message: "You do not have permission to do that." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found (or outside your scope)." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: "Some fields are missing or invalid." };
  console.error("audit action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
const uuid = z.string().uuid();

export async function runScanAction(): Promise<Res> {
  try { const { actor, orgId } = await ctx(); const r = await runScan(actor, orgId); revalidatePath("/audit-intelligence"); return { ok: true, message: `Scanned ${r.invoices} invoices${r.truncated ? " (limit reached)" : ""}: ${r.created} new alerts, ${r.redetected} re-detected, ${r.noLongerDetected} no longer detected.` }; } catch (e) { return fail(e); }
}
export async function commentAction(alertId: string, body: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); await commentOnAlert(actor, orgId, uuid.parse(alertId), z.string().max(4000).parse(body)); revalidatePath(`/audit-intelligence/alerts/${alertId}`); return { ok: true, message: "Comment added." }; } catch (e) { return fail(e); }
}
export async function statusAction(alertId: string, t: { to: string; note: string; resolutionCode?: string; assignToMe?: boolean }): Promise<Res> {
  try {
    const { actor, orgId } = await ctx();
    const p = z.object({ to: z.enum(["INVESTIGATING", "ACKNOWLEDGED", "RESOLVED", "DISMISSED", "OPEN"]), note: z.string().max(4000), resolutionCode: z.enum(["CORRECTED", "EXPLAINED_BENIGN", "CONFIRMED_ISSUE", "FALSE_POSITIVE", "DUPLICATE_ALERT", "OTHER"]).optional(), assignToMe: z.boolean().optional() }).parse(t);
    await changeAlertStatus(actor, orgId, uuid.parse(alertId), p);
    revalidatePath(`/audit-intelligence/alerts/${alertId}`);
    return { ok: true, message: "Status updated." };
  } catch (e) { return fail(e); }
}
export async function explainAction(alertId: string): Promise<Res> {
  try { const { actor, orgId } = await ctx(); const r = await explainAlert(actor, orgId, uuid.parse(alertId)); revalidatePath(`/audit-intelligence/alerts/${alertId}`); return { ok: r.status === "OK", message: r.status === "OK" ? "Explanation generated (advisory)." : `The model's reply could not be used (${r.status.toLowerCase().replace("_", " ")}). The rule evidence is unaffected.` }; } catch (e) { return fail(e); }
}
export async function saveRuleAction(ruleId: string, s: { enabled: boolean; severity: string | null; params: Record<string, number> }): Promise<Res> {
  try {
    const { actor, orgId } = await ctx();
    const p = z.object({ enabled: z.boolean(), severity: z.enum(["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO"]).nullable(), params: z.record(z.string(), z.number()) }).parse(s);
    await saveRuleSetting(actor, orgId, z.string().max(60).parse(ruleId), p);
    revalidatePath("/audit-intelligence");
    return { ok: true, message: "Rule saved. It applies from the next scan." };
  } catch (e) { return fail(e); }
}
export async function verifyChainAction(): Promise<Res & { result?: Awaited<ReturnType<typeof verifyAuditChain>> }> {
  try { const { actor, orgId } = await ctx(); const r = await verifyAuditChain(actor, orgId); return { ok: r.ok, result: r, message: r.ok ? `Verified ${r.checked} entries; chain intact${r.batches.length ? `, ${r.batches.filter((b) => b.ok).length}/${r.batches.length} batches match` : ""}.` : `Verification FAILED at entry ${r.firstBadSeq}: ${r.reason}.` }; } catch (e) { return fail(e); }
}
export async function sealBatchAction(): Promise<Res> {
  try { const { actor, orgId } = await ctx(); const b = await createIntegrityBatch(actor, orgId); revalidatePath("/audit-intelligence"); return { ok: true, message: `Sealed batch ${b.batchNumber} (${b.entryCount} entries), Merkle root ${b.rootHash.slice(0, 16)}…` }; } catch (e) { return fail(e); }
}
