import { describe, expect, it } from "vitest";
import { buildLlm, hashEmbedder, LlmError, ollamaEmbedder, ollamaGenerator, openAiCompatibleEmbedder, openAiCompatibleGenerator } from "../providers";

type Call = { url: string; body: any; headers: Record<string, string> };
function fakeFetch(handler: (c: Call) => Response | Promise<Response>, calls: Call[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const c = { url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> };
    calls.push(c);
    if (init.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    return handler(c);
  }) as unknown as typeof fetch;
}
const streamOf = (parts: string[], delayMs = 0) => new Response(new ReadableStream({
  async start(ctl) { for (const p of parts) { if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); ctl.enqueue(new TextEncoder().encode(p)); } ctl.close(); },
}));
const cfg = (f: typeof fetch, over = {}) => ({ baseUrl: "http://llm.local/", model: "configured-model", timeoutMs: 2000, fetchImpl: f, ...over });
const fails = async (p: Promise<unknown>, code: string) => { try { await p; } catch (e) { expect(e instanceof LlmError && e.code).toBe(code); return; } throw new Error("expected failure"); };

describe("Ollama provider", () => {
  it("streams NDJSON chat deltas (split across chunks) and reports usage", async () => {
    const calls: Call[] = [];
    const g = ollamaGenerator(cfg(fakeFetch(() => streamOf(['{"message":{"content":"Sales "}}\n{"mess', 'age":{"content":"were ₹10"}}\n', '{"done":true,"prompt_eval_count":120,"eval_count":9}\n']), calls)));
    const r = await g.complete([{ role: "user", content: "q" }], { maxTokens: 50 });
    expect(r.text).toBe("Sales were ₹10");
    expect(r.usage).toEqual({ promptTokens: 120, completionTokens: 9 });
    expect(calls[0].url).toBe("http://llm.local/api/chat");
    expect(calls[0].body).toMatchObject({ model: "configured-model", stream: true, options: { num_predict: 50 } });
  });
  it("rejects a stream that ends before done", async () => {
    const g = ollamaGenerator(cfg(fakeFetch(() => streamOf(['{"message":{"content":"partial"}}\n']))));
    await fails(g.complete([{ role: "user", content: "q" }]), "INVALID_RESPONSE");
  });
  it("rejects malformed lines and server-reported errors", async () => {
    await fails(ollamaGenerator(cfg(fakeFetch(() => streamOf(["not json\n"])))).complete([]), "INVALID_RESPONSE");
    await fails(ollamaGenerator(cfg(fakeFetch(() => streamOf(['{"error":"model not found"}\n'])))).complete([]), "HTTP");
  });
  it("maps HTTP errors without leaking the body", async () => {
    try { await ollamaGenerator(cfg(fakeFetch(() => new Response("secret prompt echo", { status: 500 })))).complete([]); throw new Error("x"); }
    catch (e) { expect((e as LlmError).code).toBe("HTTP"); expect((e as LlmError).status).toBe(500); expect((e as Error).message).not.toContain("secret"); }
  });
  it("times out", async () => {
    const slow = fakeFetch(() => new Promise<Response>((_, rej) => setTimeout(() => rej(Object.assign(new Error("t"), { name: "TimeoutError" })), 50)));
    await fails(ollamaGenerator(cfg(slow, { timeoutMs: 1000 })).complete([]), "TIMEOUT");
  });
  it("treats an unreachable server as HTTP", async () => {
    await fails(ollamaGenerator(cfg(fakeFetch(() => { throw new TypeError("fetch failed"); }))).complete([]), "HTTP");
  });
  it("embeds a batch and validates the shape", async () => {
    const e = ollamaEmbedder(cfg(fakeFetch(() => Response.json({ embeddings: [Array(8).fill(0.1), Array(8).fill(0.2)], prompt_eval_count: 7 }))));
    expect(await e.embed(["a", "b"])).toMatchObject({ dims: 8, model: "configured-model", promptTokens: 7 });
    await fails(ollamaEmbedder(cfg(fakeFetch(() => Response.json({ embeddings: [Array(8).fill(0.1)] })))).embed(["a", "b"]), "INVALID_RESPONSE");
    await fails(ollamaEmbedder(cfg(fakeFetch(() => Response.json({ embeddings: [[1, 2]] })))).embed(["a"]), "INVALID_RESPONSE");
  });
});

describe("OpenAI-compatible provider (vLLM / llama.cpp / LM Studio)", () => {
  it("streams SSE deltas with usage and sends the bearer key", async () => {
    const calls: Call[] = [];
    const sse = ['data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n', 'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n', 'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n', "data: [DONE]\n\n"];
    const g = openAiCompatibleGenerator(cfg(fakeFetch(() => streamOf(sse), calls), { apiKey: "k" }));
    const s = g.stream([{ role: "user", content: "hi" }]);
    const parts: string[] = [];
    for await (const d of s.deltas) parts.push(d);
    expect(parts).toEqual(["Hel", "lo"]);
    expect(await s.usage).toEqual({ promptTokens: 5, completionTokens: 2 });
    expect(calls[0].url).toBe("http://llm.local/v1/chat/completions");
    expect(calls[0].headers.authorization).toBe("Bearer k");
  });
  it("embeds in index order", async () => {
    const e = openAiCompatibleEmbedder(cfg(fakeFetch(() => Response.json({ data: [{ index: 1, embedding: Array(8).fill(2) }, { index: 0, embedding: Array(8).fill(1) }] }))));
    expect((await e.embed(["a", "b"])).vectors.map((v) => v[0])).toEqual([1, 2]);
  });
});

describe("configuration", () => {
  it("never invents a model name", () => {
    const b = buildLlm({ provider: "ollama", embeddingProvider: "ollama", baseUrl: "http://x", timeoutMs: 1000 });
    expect(b.generator).toBeNull();
    expect(b.embedder).toBeNull();
    expect(b.problems).toHaveLength(2);
  });
  it("builds configured providers; none disables generation", () => {
    const b = buildLlm({ provider: "openai_compatible", embeddingProvider: "hash", baseUrl: "http://x", generationModel: "g", timeoutMs: 1000 });
    expect(b.generator?.model).toBe("g");
    expect(b.embedder?.provider).toBe("hash");
    expect(buildLlm({ provider: "none", embeddingProvider: "none", timeoutMs: 1000 }).generator).toBeNull();
  });
  it("hash embedder is deterministic, normalised and word-sensitive", async () => {
    const e = hashEmbedder(64);
    const [a, b, c] = (await e.embed(["steel rod invoice", "steel rod invoice", "copper wire"])).vectors;
    expect(a).toEqual(b);
    expect(Math.hypot(...a)).toBeCloseTo(1, 6);
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i], 0);
    expect(dot(a, b)).toBeGreaterThan(dot(a, c));
  });
});
