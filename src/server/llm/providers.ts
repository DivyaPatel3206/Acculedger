/**
 * Provider-independent LLM layer. No vendor SDKs; plain HTTP to a locally hosted or open-source model server.
 *
 *  - "ollama":            POST {base}/api/embed and {base}/api/chat (NDJSON streaming)
 *  - "openai_compatible": POST {base}/v1/embeddings and {base}/v1/chat/completions (SSE streaming) — the wire
 *                          format served by vLLM, llama.cpp server, LM Studio, LocalAI, TGI and similar
 *  - "hash":              deterministic feature-hashing embedder (development/tests; no semantics beyond shared words)
 *  - "none":              no generation; the assistant answers extractively from facts and passages
 *
 * Model names always come from configuration (RAG_GENERATION_MODEL / RAG_EMBEDDING_MODEL).
 * This module has no "server-only" import so it can be unit-tested; it is only imported from server code.
 */
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type Usage = { promptTokens: number | null; completionTokens: number | null };
export type ChatOptions = { maxTokens?: number; temperature?: number; json?: boolean; signal?: AbortSignal };
export type EmbedResult = { vectors: number[][]; model: string; dims: number; promptTokens: number | null };

export type LlmErrorCode = "NOT_CONFIGURED" | "TIMEOUT" | "HTTP" | "INVALID_RESPONSE" | "ABORTED";
export class LlmError extends Error {
  constructor(public code: LlmErrorCode, message: string, public status?: number) { super(message); this.name = "LlmError"; }
}

export interface Generator {
  readonly provider: string;
  readonly model: string;
  /** Streams text deltas; resolves `usage` when the stream finishes. */
  stream(messages: readonly ChatMessage[], opts?: ChatOptions): { deltas: AsyncIterable<string>; usage: Promise<Usage> };
  complete(messages: readonly ChatMessage[], opts?: ChatOptions): Promise<{ text: string; usage: Usage }>;
}
export interface Embedder {
  readonly provider: string;
  readonly model: string;
  embed(texts: readonly string[], signal?: AbortSignal): Promise<EmbedResult>;
}

type Cfg = { baseUrl: string; model: string; apiKey?: string; timeoutMs: number; fetchImpl?: typeof fetch };
const trimSlash = (s: string) => s.replace(/\/+$/, "");

async function post(cfg: Cfg, path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const f = cfg.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(cfg.timeoutMs);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await f(`${trimSlash(cfg.baseUrl)}${path}`, {
      method: "POST", signal: sig,
      headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw toLlmError(e, signal);
  }
  if (!res.ok) {
    // never include the response body: it may echo the prompt
    throw new LlmError("HTTP", `model server returned ${res.status}`, res.status);
  }
  return res;
}
function toLlmError(e: unknown, signal?: AbortSignal): LlmError {
  if (e instanceof LlmError) return e;
  const name = (e as Error)?.name;
  if (signal?.aborted) return new LlmError("ABORTED", "request cancelled");
  if (name === "TimeoutError" || name === "AbortError") return new LlmError("TIMEOUT", "model request timed out");
  return new LlmError("HTTP", "model server unreachable");
}

/** Splits a byte stream into lines (NDJSON / SSE). Enforces the timeout between chunks too. */
async function* lines(res: Response, signal?: AbortSignal): AsyncGenerator<string> {
  if (!res.body) throw new LlmError("INVALID_RESPONSE", "empty stream");
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      if (signal?.aborted) throw new LlmError("ABORTED", "request cancelled");
      let r: ReadableStreamReadResult<Uint8Array>;
      try { r = await reader.read(); } catch (e) { throw toLlmError(e, signal); }
      if (r.done) break;
      buf += dec.decode(r.value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) yield l; }
    }
    if (buf.trim()) yield buf.trim();
  } finally {
    reader.releaseLock();
  }
}
const parse = (l: string): unknown => { try { return JSON.parse(l); } catch { throw new LlmError("INVALID_RESPONSE", "malformed stream line"); } };

function streamWith(run: (push: (d: string) => void, setUsage: (u: Usage) => void) => Promise<void>) {
  let resolveUsage!: (u: Usage) => void, rejectUsage!: (e: unknown) => void;
  const usage = new Promise<Usage>((a, b) => { resolveUsage = a; rejectUsage = b; });
  usage.catch(() => {});
  const queue: string[] = [];
  let done = false, error: unknown = null, wake: (() => void) | null = null, u: Usage = { promptTokens: null, completionTokens: null };
  const started = { v: false };
  const start = () => {
    if (started.v) return; started.v = true;
    run((d) => { queue.push(d); wake?.(); }, (x) => { u = x; })
      .then(() => { done = true; resolveUsage(u); wake?.(); }, (e) => { error = e; done = true; rejectUsage(e); wake?.(); });
  };
  const deltas: AsyncIterable<string> = {
    async *[Symbol.asyncIterator]() {
      start();
      for (;;) {
        if (queue.length) { yield queue.shift()!; continue; }
        if (error) throw error;
        if (done) return;
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    },
  };
  return { deltas, usage };
}
async function collect(s: { deltas: AsyncIterable<string>; usage: Promise<Usage> }) {
  let text = "";
  for await (const d of s.deltas) text += d;
  return { text, usage: await s.usage };
}

export function ollamaGenerator(cfg: Cfg): Generator {
  const g: Generator = {
    provider: "ollama", model: cfg.model,
    stream(messages, opts = {}) {
      return streamWith(async (push, setUsage) => {
        const res = await post(cfg, "/api/chat", {
          model: cfg.model, messages, stream: true, ...(opts.json ? { format: "json" } : {}),
          options: { temperature: opts.temperature ?? 0.1, num_predict: opts.maxTokens ?? 700 },
        }, opts.signal);
        let sawDone = false;
        for await (const l of lines(res, opts.signal)) {
          const o = parse(l) as { message?: { content?: string }; done?: boolean; error?: string; prompt_eval_count?: number; eval_count?: number };
          if (o.error) throw new LlmError("HTTP", "model server reported an error");
          if (typeof o.message?.content === "string" && o.message.content) push(o.message.content);
          if (o.done) { sawDone = true; setUsage({ promptTokens: o.prompt_eval_count ?? null, completionTokens: o.eval_count ?? null }); }
        }
        if (!sawDone) throw new LlmError("INVALID_RESPONSE", "stream ended early");
      });
    },
    complete: (m, o) => collect(g.stream(m, o)),
  };
  return g;
}
export function ollamaEmbedder(cfg: Cfg): Embedder {
  return {
    provider: "ollama", model: cfg.model,
    async embed(texts, signal) {
      const res = await post(cfg, "/api/embed", { model: cfg.model, input: texts }, signal);
      const b = (await res.json().catch(() => null)) as { embeddings?: number[][]; prompt_eval_count?: number } | null;
      return checkVectors(b?.embeddings, texts.length, cfg.model, b?.prompt_eval_count ?? null);
    },
  };
}

export function openAiCompatibleGenerator(cfg: Cfg): Generator {
  const g: Generator = {
    provider: "openai_compatible", model: cfg.model,
    stream(messages, opts = {}) {
      return streamWith(async (push, setUsage) => {
        const res = await post(cfg, "/v1/chat/completions", {
          model: cfg.model, messages, stream: true, stream_options: { include_usage: true },
          temperature: opts.temperature ?? 0.1, max_tokens: opts.maxTokens ?? 700, ...(opts.json ? { response_format: { type: "json_object" } } : {}),
        }, opts.signal);
        let sawDone = false;
        for await (const l of lines(res, opts.signal)) {
          if (!l.startsWith("data:")) continue;
          const data = l.slice(5).trim();
          if (data === "[DONE]") { sawDone = true; break; }
          const o = parse(data) as { choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } | null };
          const d = o.choices?.[0]?.delta?.content;
          if (d) push(d);
          if (o.choices?.[0]?.finish_reason) sawDone = true;
          if (o.usage) setUsage({ promptTokens: o.usage.prompt_tokens ?? null, completionTokens: o.usage.completion_tokens ?? null });
        }
        if (!sawDone) throw new LlmError("INVALID_RESPONSE", "stream ended early");
      });
    },
    complete: (m, o) => collect(g.stream(m, o)),
  };
  return g;
}
export function openAiCompatibleEmbedder(cfg: Cfg): Embedder {
  return {
    provider: "openai_compatible", model: cfg.model,
    async embed(texts, signal) {
      const res = await post(cfg, "/v1/embeddings", { model: cfg.model, input: texts }, signal);
      const b = (await res.json().catch(() => null)) as { data?: { index: number; embedding: number[] }[]; usage?: { prompt_tokens?: number } } | null;
      const v = b?.data ? [...b.data].sort((a, c) => a.index - c.index).map((d) => d.embedding) : undefined;
      return checkVectors(v, texts.length, cfg.model, b?.usage?.prompt_tokens ?? null);
    },
  };
}
function checkVectors(v: number[][] | undefined, n: number, model: string, tokens: number | null): EmbedResult {
  if (!Array.isArray(v) || v.length !== n || !v.every((x) => Array.isArray(x) && x.length === v[0].length && x.every(Number.isFinite)))
    throw new LlmError("INVALID_RESPONSE", "embedding response has the wrong shape");
  const dims = v[0]?.length ?? 0;
  if (n > 0 && (dims < 8 || dims > 4096)) throw new LlmError("INVALID_RESPONSE", `unsupported embedding size ${dims}`);
  return { vectors: v, model, dims, promptTokens: tokens };
}

/** Deterministic embedder: hashed unigrams + bigrams, L2-normalised. For development and tests only. */
export function hashEmbedder(dims = 256): Embedder {
  const model = `hash-${dims}-v1`;
  const h = (s: string) => { let x = 2166136261; for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; };
  return {
    provider: "hash", model,
    async embed(texts) {
      const vectors = texts.map((t) => {
        const v = new Array<number>(dims).fill(0);
        const w = t.toLowerCase().match(/[a-z0-9]+/g) ?? [];
        const feats = [...w, ...w.slice(1).map((x, i) => `${w[i]}_${x}`)];
        for (const f of feats) { const k = h(f); v[k % dims] += (k & 0x80000000) ? -1 : 1; }
        const n = Math.hypot(...v) || 1;
        return v.map((x) => x / n);
      });
      return { vectors, model, dims, promptTokens: null };
    },
  };
}

export type LlmConfig = {
  provider: "ollama" | "openai_compatible" | "none";
  embeddingProvider: "ollama" | "openai_compatible" | "hash" | "none";
  baseUrl?: string; apiKey?: string; generationModel?: string; embeddingModel?: string; timeoutMs: number; fetchImpl?: typeof fetch;
};
/** Builds the configured generator/embedder. Missing model names disable that half rather than guessing a default. */
export function buildLlm(c: LlmConfig): { generator: Generator | null; embedder: Embedder | null; problems: string[] } {
  const problems: string[] = [];
  const cfg = (model?: string): Cfg | null => (c.baseUrl && model ? { baseUrl: c.baseUrl, model, apiKey: c.apiKey, timeoutMs: c.timeoutMs, fetchImpl: c.fetchImpl } : null);
  let generator: Generator | null = null, embedder: Embedder | null = null;
  if (c.provider !== "none") {
    const g = cfg(c.generationModel);
    if (!g) problems.push("RAG_BASE_URL and RAG_GENERATION_MODEL are required for generation");
    else generator = c.provider === "ollama" ? ollamaGenerator(g) : openAiCompatibleGenerator(g);
  }
  if (c.embeddingProvider === "hash") embedder = hashEmbedder();
  else if (c.embeddingProvider !== "none") {
    const e = cfg(c.embeddingModel);
    if (!e) problems.push("RAG_BASE_URL and RAG_EMBEDDING_MODEL are required for embeddings (keyword search still works)");
    else embedder = c.embeddingProvider === "ollama" ? ollamaEmbedder(e) : openAiCompatibleEmbedder(e);
  }
  return { generator, embedder, problems };
}
