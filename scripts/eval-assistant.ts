/**
 * Runs a FinQA / TAT-QA regression set against the configured local model (RAG_PROVIDER, RAG_BASE_URL,
 * RAG_GENERATION_MODEL). Nothing here names a model. Datasets are not bundled.
 *
 *   pnpm eval:assistant --finqa data/eval/finqa/dev.json --limit 200
 *   pnpm eval:assistant --tatqa data/eval/tatqa/tatqa_dataset_dev.json --limit 200 --out eval-report-assistant.json
 *   add --min-accuracy 0.5 to fail (exit 1) below a threshold in CI
 *
 * Compare the printed accuracy and invented-number count before and after changing the model or the prompt.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { buildLlm } from "../src/server/llm/providers";
import { fromFinqa, fromTatqa, judge, summarise, SYSTEM_PROMPT, userPrompt, type QaItem } from "../src/server/rag/qa-eval";

const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const limit = Number(arg("limit") ?? 100);

let items: QaItem[] = [];
if (arg("finqa")) items.push(...fromFinqa(JSON.parse(readFileSync(arg("finqa")!, "utf8"))));
if (arg("tatqa")) items.push(...fromTatqa(JSON.parse(readFileSync(arg("tatqa")!, "utf8"))));
if (!items.length) { console.error("Pass --finqa FILE and/or --tatqa FILE."); process.exit(2); }
items = items.slice(0, limit);

const env = process.env;
const { generator, problems } = buildLlm({
  provider: (env.RAG_PROVIDER ?? "none") as "ollama" | "openai_compatible" | "none",
  embeddingProvider: "none",
  baseUrl: env.RAG_BASE_URL, apiKey: env.RAG_API_KEY, generationModel: env.RAG_GENERATION_MODEL,
  timeoutMs: Number(env.RAG_TIMEOUT_MS ?? 60_000),
});
if (!generator) { console.error(`No generation model configured: ${problems.join("; ") || "set RAG_PROVIDER"}`); process.exit(2); }

async function main(gen: NonNullable<typeof generator>) {
const outcomes = [];
for (const [i, q] of items.entries()) {
  let raw = "";
  try {
    raw = (await gen.complete([{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: userPrompt(q) }], { temperature: 0, maxTokens: 120, json: true })).text;
  } catch (e) {
    raw = `ERROR ${(e as Error).message}`;
  }
  outcomes.push(judge(q, raw));
  if ((i + 1) % 20 === 0) console.log(`${i + 1}/${items.length}`);
}
const r = summarise(items, outcomes);
console.log(`\nModel ${gen.provider}/${gen.model} on ${r.items} questions`);
console.log(`Accuracy ${r.accuracy == null ? "n/a" : (r.accuracy * 100).toFixed(1) + "%"} · declined ${r.declined} · model errors ${r.errors} · unparseable ${r.parseFailures} · answers with an invented number ${r.withInventedNumbers}`);
for (const [k, v] of Object.entries(r.bySource)) console.log(`  ${k}: ${v.correct}/${v.items}`);
if (arg("out")) writeFileSync(arg("out")!, JSON.stringify({ model: `${gen.provider}/${gen.model}`, report: r, outcomes }, null, 2));
const min = arg("min-accuracy");
if (min && (r.accuracy ?? 0) < Number(min)) process.exit(1);
}
void main(generator);
