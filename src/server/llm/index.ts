import "server-only";
import { getEnv } from "@/lib/env";
import { buildLlm, type Embedder, type Generator } from "./providers";

export * from "./providers";

export type RagSettings = {
  topK: number; similarityThreshold: number; maxContextTokens: number; maxAnswerTokens: number; timeoutMs: number;
  userMessagesPerMinute: number; orgDailyTokens: number; orgDailyMessages: number;
};
let cached: { generator: Generator | null; embedder: Embedder | null; problems: string[]; settings: RagSettings } | undefined;

/** The configured model stack. Nothing here names a model; everything comes from RAG_* variables. */
export function getLlm() {
  if (cached) return cached;
  const e = getEnv();
  const built = buildLlm({
    provider: e.RAG_PROVIDER,
    embeddingProvider: e.RAG_EMBEDDING_PROVIDER ?? (e.RAG_PROVIDER === "none" ? (e.NODE_ENV === "production" ? "none" : "hash") : e.RAG_PROVIDER),
    baseUrl: e.RAG_BASE_URL, apiKey: e.RAG_API_KEY, generationModel: e.RAG_GENERATION_MODEL, embeddingModel: e.RAG_EMBEDDING_MODEL,
    timeoutMs: e.RAG_TIMEOUT_MS,
  });
  return (cached = {
    ...built,
    settings: {
      topK: e.RAG_TOP_K, similarityThreshold: e.RAG_SIMILARITY_THRESHOLD, maxContextTokens: e.RAG_MAX_CONTEXT_TOKENS, maxAnswerTokens: e.RAG_MAX_ANSWER_TOKENS,
      timeoutMs: e.RAG_TIMEOUT_MS, userMessagesPerMinute: e.AI_USER_MESSAGES_PER_MINUTE, orgDailyTokens: e.AI_ORG_DAILY_TOKENS, orgDailyMessages: e.AI_ORG_DAILY_MESSAGES,
    },
  });
}
/** Tests only. */
export const __resetLlm = () => { cached = undefined; };
