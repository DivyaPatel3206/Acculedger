/**
 * Field-level evaluation of the invoice extractor. No network, no database.
 *
 *   pnpm eval:extraction --synthetic 60 --noise 0.25
 *   pnpm eval:extraction --jsonl data/eval/my-gst-invoices.jsonl --out eval-report.json --min-f1 0.9
 *   pnpm eval:extraction --sroie-boxes <dir of box .txt> --sroie-keys <dir of key .txt>
 *   pnpm eval:extraction --docile-ann <dir of annotation .json> --docile-text <dir of <id>.txt page text>
 *
 * Datasets are NOT bundled: download SROIE / DocILE yourself and accept their licences (both are research datasets).
 * Your own labelled invoices go in a JSON Lines file, one {"id","source","pages":[{"pageNo","text"}],"gold":{…}} per
 * line; keep real invoices out of git (data/eval/ is git-ignored).
 * --min-f1 makes the script exit 1 when micro F1 over header fields is below the threshold (for CI).
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import { evaluate, formatReport, fromDocile, fromSroie, parseJsonl, syntheticGstInvoices, type EvalDoc } from "../src/server/extraction/eval";

const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const docs: EvalDoc[] = [];

if (arg("synthetic")) docs.push(...syntheticGstInvoices(Number(arg("synthetic")), Number(arg("seed") ?? 7), { noise: Number(arg("noise") ?? 0) }));
if (arg("jsonl")) docs.push(...parseJsonl(readFileSync(arg("jsonl")!, "utf8")));
if (arg("sroie-boxes") && arg("sroie-keys")) {
  const boxes = arg("sroie-boxes")!, keys = arg("sroie-keys")!;
  for (const f of readdirSync(boxes).filter((x) => x.endsWith(".txt"))) {
    const k = join(keys, f);
    if (existsSync(k)) docs.push(fromSroie(basename(f, ".txt"), readFileSync(join(boxes, f), "utf8"), readFileSync(k, "utf8")));
  }
}
if (arg("docile-ann") && arg("docile-text")) {
  const ann = arg("docile-ann")!, txt = arg("docile-text")!;
  for (const f of readdirSync(ann).filter((x) => x.endsWith(".json"))) {
    const id = basename(f, ".json"), t = join(txt, `${id}.txt`);
    if (!existsSync(t)) continue;
    const pages = readFileSync(t, "utf8").split("\f").map((text, i) => ({ pageNo: i + 1, text }));
    docs.push(fromDocile(id, pages, JSON.parse(readFileSync(join(ann, f), "utf8"))));
  }
}
if (!docs.length) {
  console.error("No documents. Pass --synthetic N, --jsonl FILE, --sroie-boxes/--sroie-keys or --docile-ann/--docile-text.");
  process.exit(2);
}

const report = evaluate(docs);
console.log(formatReport(report));
if (arg("out")) {
  writeFileSync(arg("out")!, JSON.stringify(report, null, 2));
  console.log(`\nFull report with ${report.mismatches.length} mismatches written to ${arg("out")}`);
}
const min = arg("min-f1");
if (min && (report.micro.f1 ?? 0) < Number(min)) {
  console.error(`\nMicro F1 ${report.micro.f1} is below --min-f1 ${min}`);
  process.exit(1);
}
