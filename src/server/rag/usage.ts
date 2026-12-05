import "server-only";
import type { Tx } from "@/server/db/tenant";
import { LlmError, type Usage } from "@/server/llm/providers";

/** Token/latency logging. Never stores prompts, answers or document text. */
export async function logUsage(tx: Tx, e: {
  orgId: string; userId: string; kind: "EMBEDDING" | "GENERATION"; purpose: "CHAT" | "INGEST" | "RECOMMENDATION" | "HSN";
  provider: string; model: string; usage: Usage | null; latencyMs: number;
  status: "OK" | "ERROR" | "TIMEOUT" | "INVALID_RESPONSE" | "QUOTA_EXCEEDED"; error?: unknown;
}) {
  const status = e.error instanceof LlmError ? (e.error.code === "TIMEOUT" ? "TIMEOUT" : e.error.code === "INVALID_RESPONSE" ? "INVALID_RESPONSE" : "ERROR") : e.status;
  await tx.aiUsageLog.create({
    data: {
      orgId: e.orgId, userId: e.userId, kind: e.kind, purpose: e.purpose, provider: e.provider, model: e.model.slice(0, 200),
      promptTokens: e.usage?.promptTokens ?? 0, completionTokens: e.usage?.completionTokens ?? 0, latencyMs: Math.max(0, Math.round(e.latencyMs)),
      status, errorCode: e.error instanceof LlmError ? e.error.code : e.error ? "UNKNOWN" : null,
    },
  });
}

export type QuotaState = { ok: true } | { ok: false; reason: "USER_RATE" | "ORG_MESSAGES" | "ORG_TOKENS"; retryAfterSec: number };
/**
 * Per-user rate limit (messages in the last minute) and per-organization daily limits (messages and tokens),
 * counted from the persisted messages and usage logs so they hold across server instances.
 */
export async function checkQuota(tx: Tx, orgId: string, userId: string, limits: { userMessagesPerMinute: number; orgDailyMessages: number; orgDailyTokens: number }): Promise<QuotaState> {
  const [r] = await tx.$queryRaw<{ userMinute: number; orgDay: number; tokensDay: bigint }[]>`
    SELECT
      (SELECT count(*)::int FROM chat_messages WHERE "orgId" = ${orgId}::uuid AND "userId" = ${userId}::uuid AND role = 'user' AND "createdAt" > now() - interval '1 minute') AS "userMinute",
      (SELECT count(*)::int FROM rag_retrieval_logs WHERE "orgId" = ${orgId}::uuid AND "createdAt" > now() - interval '1 day') AS "orgDay",
      (SELECT COALESCE(sum("promptTokens" + "completionTokens"), 0)::bigint FROM ai_usage_logs WHERE "orgId" = ${orgId}::uuid AND "createdAt" > now() - interval '1 day') AS "tokensDay"`;
  if (r.userMinute >= limits.userMessagesPerMinute) return { ok: false, reason: "USER_RATE", retryAfterSec: 60 };
  if (r.orgDay >= limits.orgDailyMessages) return { ok: false, reason: "ORG_MESSAGES", retryAfterSec: 3600 };
  if (Number(r.tokensDay) >= limits.orgDailyTokens) return { ok: false, reason: "ORG_TOKENS", retryAfterSec: 3600 };
  return { ok: true };
}
