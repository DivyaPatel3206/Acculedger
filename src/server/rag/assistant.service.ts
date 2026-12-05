import "server-only";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { withTenant, type TenantContext, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { can, type Actor } from "@/server/security/permissions";
import { localDate } from "@/server/reminders/plan";
import { getLlm, LlmError, type Usage } from "@/server/llm";
import { buildMessages, citationsFor, keywordQuery, looksLikeInjection, rerank, selectContext, type Citation, type Fact, type RetrievedChunk } from "./context";
import { followUps, resolveFollowUp, type Intent } from "./intent";
import { mask, sha256 } from "./text";
import { runTools, type ToolResult } from "./tools";
import { checkQuota, logUsage } from "./usage";
import { extractiveAnswer, UNAVAILABLE, validateAnswer } from "./validate";
import { SOURCE_RESOURCE } from "./ingest.service";

/**
 * The financial assistant: query → intent → read-only tools + hybrid retrieval → context → local model → validated,
 * cited answer. It never writes business data. Conversations are private to the user (RLS), and every number in
 * an accepted answer must come from a tool result; otherwise the deterministic extractive answer is used.
 */
export type AssistantEvent =
  | { type: "meta"; threadId: string; messageId: string; intent: string; tools: string[] }
  | { type: "delta"; text: string }
  | { type: "final"; messageId: string; content: string; citations: Citation[]; followUps: string[]; grounded: boolean; status: "COMPLETE" | "REFUSED"; notice?: string; mode: "model" | "extractive" }
  | { type: "error"; code: "RATE_LIMITED" | "QUOTA_EXCEEDED" | "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "INTERNAL"; message: string; retryAfterSec?: number };

const input = z.object({ message: z.string().trim().min(1).max(2000), threadId: z.string().uuid().optional() });
const json = (v: unknown) => v as Prisma.InputJsonValue;

/** Members only: the assistant reads with the member's own permissions. Auditors and customers have other views. */
export function canUseAssistant(actor: Actor, orgId: string) {
  return !!actor.membership && actor.membership.orgId === orgId && actor.persona !== "AUDITOR" && actor.persona !== "CUSTOMER" && actor.persona !== "ADMIN";
}
const ctxOf = (actor: Actor, orgId: string): TenantContext & { orgId: string } => ({ userId: actor.userId, orgId, mode: "member" });
const readableResources = (actor: Actor, orgId: string) => [...new Set(Object.values(SOURCE_RESOURCE))].filter((r) => can(actor, `${r}:read`, { orgId }));

/** `llm` is injectable for tests; production uses the RAG_* configuration. */
export async function* ask(actor: Actor, orgId: string, raw: unknown, signal?: AbortSignal, llmOverride?: ReturnType<typeof getLlm>): AsyncGenerator<AssistantEvent> {
  const t0 = Date.now();
  if (!canUseAssistant(actor, orgId)) { yield { type: "error", code: "FORBIDDEN", message: "The assistant is available to members of this business." }; return; }
  const parsed = input.safeParse(raw);
  if (!parsed.success) { yield { type: "error", code: "INVALID_INPUT", message: "Ask a question of up to 2,000 characters." }; return; }
  const env = getEnv(), llm = llmOverride ?? getLlm(), s = llm.settings, ctx = ctxOf(actor, orgId), today = localDate(new Date(), env.APP_TIMEZONE);
  const question = mask(parsed.data.message).text; // identifiers typed by the user are not stored or sent in full

  // 1. Quotas, thread, user message, history — one short transaction.
  const start = await withTenant(ctx, async (tx) => {
    const quota = await checkQuota(tx, orgId, actor.userId, s);
    if (!quota.ok) return { quota } as const;
    const thread = parsed.data.threadId
      ? await tx.chatThread.findFirst({ where: { id: parsed.data.threadId, orgId, userId: actor.userId, deletedAt: null }, select: { id: true } })
      : await tx.chatThread.create({ data: { orgId, userId: actor.userId, title: question.slice(0, 80) }, select: { id: true } });
    if (!thread) return { notFound: true } as const;
    const history = await tx.chatMessage.findMany({ where: { threadId: thread.id, status: { in: ["COMPLETE", "REFUSED"] } }, orderBy: { createdAt: "desc" }, take: 6, select: { role: true, content: true } });
    await tx.chatMessage.create({ data: { threadId: thread.id, orgId, userId: actor.userId, role: "user", content: question } });
    const reply = await tx.chatMessage.create({ data: { threadId: thread.id, orgId, userId: actor.userId, role: "assistant", content: "", status: "STREAMING" }, select: { id: true } });
    await tx.chatThread.update({ where: { id: thread.id }, data: { updatedAt: new Date() } });
    return { threadId: thread.id, messageId: reply.id, history: history.reverse() as { role: "user" | "assistant"; content: string }[] } as const;
  });
  if ("quota" in start && start.quota && !start.quota.ok) {
    await withTenant(ctx, (tx) => logUsage(tx, { orgId, userId: actor.userId, kind: "GENERATION", purpose: "CHAT", provider: llm.generator?.provider ?? "none", model: llm.generator?.model ?? "none", usage: null, latencyMs: 0, status: "QUOTA_EXCEEDED" }));
    yield { type: "error", code: start.quota.reason === "USER_RATE" ? "RATE_LIMITED" : "QUOTA_EXCEEDED", message: start.quota.reason === "USER_RATE" ? "You're sending messages quickly. Please wait a minute and try again." : "Your organization has reached today's assistant limit. It resets within 24 hours.", retryAfterSec: start.quota.retryAfterSec };
    return;
  }
  if ("notFound" in start) { yield { type: "error", code: "NOT_FOUND", message: "That conversation was not found." }; return; }
  const { threadId, messageId, history } = start as { threadId: string; messageId: string; history: { role: "user" | "assistant"; content: string }[] };
  const prevQuestion = [...history].reverse().find((h) => h.role === "user")?.content ?? null;
  const intent: Intent = resolveFollowUp(question, prevQuestion, today);
  yield { type: "meta", threadId, messageId, intent: intent.kind === "REFUSE_ACTION" ? "REFUSE_ACTION" : intent.label, tools: intent.kind === "STRUCTURED" ? intent.tools.map((t) => t.tool) : [] };

  try {
    // 2. Read-only requests only.
    if (intent.kind === "REFUSE_ACTION") {
      await withTenant(ctx, async (tx) => {
        await finish(tx, messageId, { content: intent.reason, status: "REFUSED", intent: "REFUSE_ACTION", citations: [], toolCalls: [], followUps: followUps(intent), grounded: true, latencyMs: Date.now() - t0 });
        await tx.ragRetrievalLog.create({ data: { orgId, userId: actor.userId, messageId, intent: "REFUSE_ACTION", queryHash: sha256(question), latencyMs: Date.now() - t0 } });
      });
      yield { type: "final", messageId, content: intent.reason, citations: [], followUps: followUps(intent), grounded: true, status: "REFUSED", mode: "extractive" };
      return;
    }

    // 3. Query embedding (outside any transaction; failures fall back to keyword search).
    let embedding: number[] | null = null, embedModel: string | null = null;
    if (intent.useDocuments && llm.embedder) {
      const te = Date.now();
      try {
        const r = await llm.embedder.embed([question], signal);
        embedding = r.vectors[0]; embedModel = r.model;
        await withTenant(ctx, (tx) => logUsage(tx, { orgId, userId: actor.userId, kind: "EMBEDDING", purpose: "CHAT", provider: llm.embedder!.provider, model: r.model, usage: { promptTokens: r.promptTokens, completionTokens: 0 }, latencyMs: Date.now() - te, status: "OK" }));
      } catch (e) {
        await withTenant(ctx, (tx) => logUsage(tx, { orgId, userId: actor.userId, kind: "EMBEDDING", purpose: "CHAT", provider: llm.embedder!.provider, model: llm.embedder!.model, usage: null, latencyMs: Date.now() - te, status: "ERROR", error: e }));
      }
    }

    // 4. Tools and retrieval in one transaction (RLS + explicit org filters + per-tool authorization).
    const tr = Date.now();
    const { results, chunks, injection } = await withTenant(ctx, async (tx) => {
      const results = intent.kind === "STRUCTURED" ? await runTools(tx, { actor, orgId, today, tz: env.APP_TIMEZONE }, intent.tools) : [];
      let chunks: (RetrievedChunk & { score: number })[] = [];
      if (intent.useDocuments) {
        const resources = readableResources(actor, orgId);
        const rows = resources.length ? await tx.$queryRaw<RetrievedChunk[]>`
          SELECT * FROM rag_hybrid_search(${keywordQuery(question)}, ${embedding}::real[], ${embedModel ?? ""}, ${resources}::text[], NULL::text[], ${s.topK}::int, ${s.similarityThreshold}::float8)` : [];
        chunks = rerank(question, rows.map((r) => ({ ...r, similarity: r.similarity == null ? null : Number(r.similarity), rrf: Number(r.rrf), keywordRank: r.keywordRank == null ? null : Number(r.keywordRank) }))).slice(0, s.topK);
      }
      const injection = chunks.filter((c) => looksLikeInjection(c.content)).map((c) => c.chunkId);
      await tx.ragRetrievalLog.create({ data: {
        orgId, userId: actor.userId, messageId, intent: intent.label.slice(0, 200), queryHash: sha256(question), chunkIds: chunks.map((c) => c.chunkId),
        scores: json(chunks.map((c) => ({ id: c.chunkId, score: Math.round(c.score * 1000) / 1000, similarity: c.similarity, keyword: c.keywordRank, injection: injection.includes(c.chunkId) }))),
        tools: results.map((r) => `${r.tool}:${r.status}`), embeddingModel: embedModel, latencyMs: Date.now() - tr,
      } });
      return { results, chunks, injection };
    });

    const facts: Fact[] = results.filter((r): r is ToolResult & { fact: Fact } => !!r.fact).map((r, i) => ({ ...r.fact, id: `F${i + 1}` }));
    const ctxSel = selectContext(facts, chunks, s.maxContextTokens);
    const citations = citationsFor(ctxSel.facts, ctxSel.chunks);
    const forbidden = results.filter((r) => r.status === "FORBIDDEN").map((r) => r.tool);
    const failed = results.filter((r) => r.status === "ERROR").map((r) => r.tool);
    const notes = [
      ...(forbidden.length ? ["Some of this information needs permissions your role does not have, so it was not included."] : []),
      ...(failed.length ? ["Part of the data could not be loaded just now; try again."] : []),
      ...(injection.length ? ["A retrieved document contained instructions; they were ignored and treated as plain text."] : []),
    ];
    const toolCalls = results.map((r) => ({ tool: r.tool, status: r.status, records: r.records, params: intent.kind === "STRUCTURED" ? intent.tools.find((t) => t.tool === r.tool)?.params ?? {} : {} }));
    const fu = followUps(intent);

    // 5. Nothing found → say so (never invent).
    if (!ctxSel.facts.length && !ctxSel.chunks.length) {
      const content = [UNAVAILABLE, ...notes].join("\n\n");
      await withTenant(ctx, (tx) => finish(tx, messageId, { content, status: "COMPLETE", intent: intent.label, citations: [], toolCalls, followUps: fu, grounded: true, latencyMs: Date.now() - t0 }));
      yield { type: "final", messageId, content, citations: [], followUps: fu, grounded: true, status: "COMPLETE", mode: "extractive" };
      return;
    }

    // 6. Generation with the configured local model, streamed; validated before it is accepted.
    const extractive = extractiveAnswer(ctxSel.facts, ctxSel.chunks);
    let content = extractive, grounded = true, mode: "model" | "extractive" = "extractive", notice: string | undefined, usage: Usage | null = null, errorCode: string | null = null;
    const gen = llm.generator;
    if (gen) {
      const tg = Date.now();
      try {
        const st = gen.stream(buildMessages(question, ctxSel.facts, ctxSel.chunks, history), { maxTokens: s.maxAnswerTokens, temperature: 0.1, signal });
        let text = "";
        for await (const d of st.deltas) { text += d; yield { type: "delta", text: d }; }
        usage = await st.usage;
        const v = validateAnswer(text, citations, ctxSel.facts, ctxSel.chunks, question);
        if (v.ok) { content = text.trim(); mode = "model"; }
        else { errorCode = "UNGROUNDED"; notice = "The generated answer could not be verified against your records, so a direct summary of the sources is shown instead."; }
        await withTenant(ctx, (tx) => logUsage(tx, { orgId, userId: actor.userId, kind: "GENERATION", purpose: "CHAT", provider: gen.provider, model: gen.model, usage, latencyMs: Date.now() - tg, status: v.ok ? "OK" : "INVALID_RESPONSE" }));
      } catch (e) {
        errorCode = e instanceof LlmError ? e.code : "UNKNOWN";
        notice = e instanceof LlmError && e.code === "TIMEOUT" ? "The language model took too long, so a direct summary of the sources is shown." : e instanceof LlmError && e.code === "ABORTED" ? "Generation was stopped." : "The language model is unavailable right now, so a direct summary of the sources is shown.";
        await withTenant(ctx, (tx) => logUsage(tx, { orgId, userId: actor.userId, kind: "GENERATION", purpose: "CHAT", provider: gen.provider, model: gen.model, usage: null, latencyMs: Date.now() - tg, status: "ERROR", error: e }));
      }
    }
    const final = [content, ...notes].join("\n\n");
    const used = citations.filter((c) => final.includes(`[${c.id}]`));
    await withTenant(ctx, (tx) => finish(tx, messageId, {
      content: final, status: "COMPLETE", intent: intent.label, citations: used, toolCalls, followUps: fu, grounded,
      provider: gen?.provider ?? null, model: gen?.model ?? null, promptTokens: usage?.promptTokens ?? null, completionTokens: usage?.completionTokens ?? null, latencyMs: Date.now() - t0, errorCode,
    }));
    yield { type: "final", messageId, content: final, citations: used, followUps: fu, grounded, status: "COMPLETE", notice, mode };
  } catch (e) {
    console.error("assistant failed", { name: (e as Error).name });
    await withTenant(ctx, (tx) => finish(tx, messageId, { content: "", status: "ERROR", errorCode: "INTERNAL", latencyMs: Date.now() - t0 })).catch(() => {});
    yield { type: "error", code: "INTERNAL", message: "Something went wrong while answering. Please try again." };
  }
}

async function finish(tx: Tx, id: string, d: { content: string; status: "COMPLETE" | "REFUSED" | "ERROR"; intent?: string; citations?: Citation[]; toolCalls?: unknown[]; followUps?: string[]; grounded?: boolean; provider?: string | null; model?: string | null; promptTokens?: number | null; completionTokens?: number | null; latencyMs?: number; errorCode?: string | null }) {
  await tx.chatMessage.update({ where: { id }, data: {
    content: d.content, status: d.status, intent: d.intent?.slice(0, 200), citations: json(d.citations ?? []), toolCalls: json(d.toolCalls ?? []), followUps: json(d.followUps ?? []),
    grounded: d.grounded ?? null, provider: d.provider ?? null, model: d.model ?? null, promptTokens: d.promptTokens ?? null, completionTokens: d.completionTokens ?? null, latencyMs: d.latencyMs ?? null, errorCode: d.errorCode ?? null,
  } });
}

// ───────────── Threads (private to the user) ─────────────
export async function listThreads(actor: Actor, orgId: string) {
  if (!canUseAssistant(actor, orgId)) return [];
  return withTenant(ctxOf(actor, orgId), (tx) => tx.chatThread.findMany({ where: { orgId, userId: actor.userId, deletedAt: null }, orderBy: { updatedAt: "desc" }, take: 50, select: { id: true, title: true, updatedAt: true } }));
}
export async function getThread(actor: Actor, orgId: string, threadId: string) {
  if (!canUseAssistant(actor, orgId)) throw new RuleError("The assistant is available to members of this business.", "42501");
  return withTenant(ctxOf(actor, orgId), async (tx) => {
    const t = await tx.chatThread.findFirst({ where: { id: threadId, orgId, userId: actor.userId, deletedAt: null }, select: { id: true, title: true, messages: { orderBy: { createdAt: "asc" }, take: 200, select: { id: true, role: true, content: true, status: true, citations: true, followUps: true, grounded: true, errorCode: true, createdAt: true } } } });
    if (!t) throw new NotFoundDbError();
    return t;
  });
}
/** Hard delete: removes the conversation and its messages (retrieval/usage logs keep only ids, hashes and counts). */
export async function deleteThread(actor: Actor, orgId: string, threadId: string) {
  if (!canUseAssistant(actor, orgId)) throw new RuleError("The assistant is available to members of this business.", "42501");
  return withTenant(ctxOf(actor, orgId), async (tx) => ({ deleted: (await tx.chatThread.deleteMany({ where: { id: threadId, orgId, userId: actor.userId } })).count }));
}
export async function clearHistory(actor: Actor, orgId: string) {
  if (!canUseAssistant(actor, orgId)) throw new RuleError("The assistant is available to members of this business.", "42501");
  return withTenant(ctxOf(actor, orgId), async (tx) => ({ deleted: (await tx.chatThread.deleteMany({ where: { orgId, userId: actor.userId } })).count }));
}

/** Source preview for a cited chunk: only if the user may read that source type, within the org. */
export async function getSourcePreview(actor: Actor, orgId: string, documentId: string) {
  if (!canUseAssistant(actor, orgId)) throw new RuleError("The assistant is available to members of this business.", "42501");
  return withTenant(ctxOf(actor, orgId), async (tx) => {
    const d = await tx.ragDocument.findFirst({ where: { id: documentId, orgId, status: "ACTIVE" }, select: { id: true, title: true, sourceType: true, sourceRecordId: true, requiredResource: true, storageDocumentId: true, version: true, updatedAt: true, chunks: { orderBy: { chunkIndex: "asc" }, take: 40, select: { chunkIndex: true, page: true, section: true, content: true } } } });
    if (!d || !can(actor, `${d.requiredResource as "documents"}:read`, { orgId })) throw new NotFoundDbError();
    return { ...d, href: d.storageDocumentId ? `/ocr-upload?document=${d.storageDocumentId}` : null };
  });
}
