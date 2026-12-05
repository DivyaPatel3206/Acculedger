import "server-only";
import { getEnv } from "@/lib/env";
import { getLlm, LlmError, type Generator } from "@/server/llm";
import { PROMPT_VERSION, classifierMessages, parseJsonObject, validateModelChoice, type Candidate, type ModelChoice } from "./ranking";

/**
 * Optional ranking of RETRIEVED candidates by the configured local/open-source generation model (server-side only).
 * Enabled when FEATURE_HSN_AI_RANKING=true and the RAG_* generation settings are present; the model name is
 * configuration, never hard-coded. The reply must be a JSON object naming a candidate code (or NONE) and is
 * validated here; anything else is rejected and the retrieval ranking is used.
 */
export class RankerError extends Error { constructor(public code: "DISABLED" | "TIMEOUT" | "HTTP" | "PARSE" | "OUT_OF_CANDIDATES", m: string) { super(m); this.name = "RankerError"; } }
export interface HsnRanker { readonly model: string; readonly promptVersion: string; rank(description: string, candidates: readonly Candidate[]): Promise<ModelChoice | "NONE"> }

export function llmRanker(generator: Generator): HsnRanker {
  return {
    model: `${generator.provider}:${generator.model}`,
    promptVersion: PROMPT_VERSION,
    async rank(description, candidates) {
      let text: string;
      try {
        ({ text } = await generator.complete(classifierMessages(description, candidates), { json: true, temperature: 0, maxTokens: 300 }));
      } catch (e) {
        throw new RankerError(e instanceof LlmError && e.code === "TIMEOUT" ? "TIMEOUT" : e instanceof LlmError && e.code === "INVALID_RESPONSE" ? "PARSE" : "HTTP", "model request failed");
      }
      const parsed = parseJsonObject(text);
      if (!parsed) throw new RankerError("PARSE", "no structured answer");
      try {
        return validateModelChoice(parsed, candidates) ?? "NONE";
      } catch (e) {
        throw new RankerError("OUT_OF_CANDIDATES", (e as Error).message);
      }
    },
  };
}
export function getRanker(): HsnRanker | null {
  if (!getEnv().FEATURE_HSN_AI_RANKING) return null;
  const { generator } = getLlm();
  return generator ? llmRanker(generator) : null;
}
