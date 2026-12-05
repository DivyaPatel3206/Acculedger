import "server-only";
import type { Prisma } from "@prisma/client";
import { withTenant } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { getLlm, LlmError, type Usage } from "@/server/llm";
import { logUsage } from "@/server/rag/usage";
import { RULES } from "./rules";
import { AI_AUDITOR_PROMPT_VERSION, buildMessages, inputHash, numbersIn, parseExplanation, type AlertInput, type Explanation } from "./ai-auditor";

/**
 * Generates an advisory explanation for an EXISTING alert (deterministic evidence first). Uses the configured model
 * layer (src/server/llm — RAG_PROVIDER / RAG_GENERATION_MODEL). The result is stored with provider, model and
 * prompt version; it never changes the alert's status or any financial record.
 */
export async function explainAlert(actor: Actor, orgId: string, alertId: string, llmOverride?: ReturnType<typeof getLlm>) {
  assertCan(actor, "risk:write", { orgId }); // generating writes an explanation row (members or risk-scoped auditors)
  const llm = llmOverride ?? getLlm();
  if (!llm.generator) throw new RuleError("No language model is configured (RAG_PROVIDER / RAG_GENERATION_MODEL). The rule evidence is complete without it.", "P0001");
  const input = await withTenant(ctxFor(actor, orgId), async (tx) => {
    const a = await tx.riskAlert.findFirst({ where: { id: alertId, orgId } });
    if (!a) throw new NotFoundDbError();
    let transaction: AlertInput["transaction"] = {}, comparison: AlertInput["comparison"] = {};
    if (a.entityType === "invoice" && a.entityId) {
      const v = await tx.invoice.findFirst({ where: { id: a.entityId, orgId }, select: { kind: true, number: true, status: true, issueDate: true, dueDate: true, subtotalPaise: true, taxPaise: true, totalPaise: true, paidPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, placeOfSupplyState: true, supplyType: true } });
      if (!v || !can(actor, v.kind === "SALES" ? "sales:read" : "purchases:read", { orgId, date: v.issueDate })) throw new NotFoundDbError();
      const r = (p: bigint) => (Number(p) / 100).toFixed(2);
      transaction = { kind: v.kind, number: v.number, status: v.status, issueDate: v.issueDate.toISOString().slice(0, 10), dueDate: v.dueDate?.toISOString().slice(0, 10) ?? null, subtotalRupees: r(v.subtotalPaise), taxRupees: r(v.taxPaise), cgstRupees: r(v.cgstPaise), sgstRupees: r(v.sgstPaise), igstRupees: r(v.igstPaise), totalRupees: r(v.totalPaise), paidRupees: r(v.paidPaise), placeOfSupplyState: v.placeOfSupplyState, supplyType: v.supplyType };
      const [st] = await tx.$queryRaw<{ n: number; median: number | null }[]>`
        SELECT count(*)::int AS n, (percentile_cont(0.5) WITHIN GROUP (ORDER BY "totalPaise") / 100.0)::float8 AS median
        FROM invoices WHERE "orgId" = ${orgId}::uuid AND kind::text = ${v.kind} AND status::text IN ('ISSUED','PARTIALLY_PAID','PAID') AND id <> ${a.entityId}::uuid`;
      comparison = { sameKindInvoices: st?.n ?? 0, medianTotalRupees: st?.median == null ? null : st.median.toFixed(2) };
    } else if (actor.persona === "AUDITOR") throw new NotFoundDbError();
    const ev = a.evidence as { facts?: AlertInput["facts"]; missingEvidence?: string[] };
    return {
      alertId: a.id, input: {
        ruleId: a.ruleId ?? a.kind, ruleTitle: RULES.find((r) => r.id === a.ruleId)?.title ?? a.kind, detection: a.detection, severity: a.severity, title: a.title, why: a.detail,
        facts: ev.facts ?? [], missingEvidence: ev.missingEvidence ?? [], transaction, comparison,
      } satisfies AlertInput,
    };
  });
  const gen = llm.generator, h = inputHash(input.input), t0 = Date.now();
  let status: "OK" | "INVALID_RESPONSE" | "ERROR" | "NOT_CONFIGURED" = "NOT_CONFIGURED", explanation: Explanation | null = null, errorCode: string | null = null, usage: Usage | null = null;
  if (gen) {
    try {
      const r = await gen.complete(buildMessages(input.input), { json: true, temperature: 0.1, maxTokens: 700 });
      usage = r.usage;
      explanation = parseExplanation(r.text, numbersIn(input.input));
      status = explanation ? "OK" : "INVALID_RESPONSE";
    } catch (e) { status = "ERROR"; errorCode = e instanceof LlmError ? e.code : "UNKNOWN"; }
  }
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const row = await tx.aiAlertExplanation.create({ data: {
      orgId, alertId, provider: gen?.provider ?? "none", model: gen?.model ?? "none", promptVersion: AI_AUDITOR_PROMPT_VERSION, inputHash: h, status,
      explanation: (explanation ?? undefined) as Prisma.InputJsonValue | undefined, errorCode, createdBy: actor.userId,
    } });
    await tx.riskAlertEvent.create({ data: { orgId, alertId, actorUserId: actor.userId, actorPersona: actor.persona, kind: "AI_EXPLANATION", body: status === "OK" ? "AI explanation generated (advisory)." : `AI explanation unavailable (${status.toLowerCase().replace("_", " ")}).`, data: { explanationId: row.id, model: `${gen?.provider ?? "none"}:${gen?.model ?? "none"}`, promptVersion: AI_AUDITOR_PROMPT_VERSION } } });
    if (gen) await logUsage(tx, { orgId, userId: actor.userId, kind: "GENERATION", purpose: "RECOMMENDATION", provider: gen.provider, model: gen.model, usage, latencyMs: Date.now() - t0, status: status === "OK" ? "OK" : status === "INVALID_RESPONSE" ? "INVALID_RESPONSE" : "ERROR" });
    return row;
  });
}
