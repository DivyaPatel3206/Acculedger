/**
 * Imports an HSN/SAC master CSV into hsn_codes (staging -> hsn_apply_import()).
 * Run with the OWNER connection (DATABASE_URL), never the app role:
 *   pnpm hsn:import --file hsn_master.csv --source "GST portal HSN/SAC master" --ref "<URL or notification>" \
 *     --version "2026-04" [--effective-from 2026-04-01] [--retire-missing] [--sample]
 * Get the file from an official source: GST portal → Services → User Services → Search HSN Code → "Download HSN
 * Directory in Excel Format". The .xlsx is read directly (both the HSN and SAC sheets); a UTF-8 CSV also works. The same file cannot be imported twice (sha256). Codes missing from a full re-import are
 * retired with --retire-missing (never deleted). Prints counts; exits non-zero on parse errors unless --allow-errors.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Client } from "pg";
import "dotenv/config";
import { parseHsnCsv, parseHsnSheets, type ParseResult } from "../src/server/hsn/csv";
import { readXlsx } from "../src/lib/xlsx-lite";

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const flag = (k: string) => args.includes(`--${k}`);
async function main() {
  const file = opt("file"), source = opt("source"), version = opt("version");
  if (!file || !source || !version) throw new Error("--file, --source and --version are required");
  const bytes = readFileSync(file), sha = createHash("sha256").update(bytes).digest("hex");
  // Day 9: the official .xlsx is read directly; CSV still works.
  const sheets = /\.xlsx$/i.test(file) ? parseHsnSheets(readXlsx(bytes)) : null;
  const parsed: ParseResult = sheets ?? parseHsnCsv(bytes.toString("utf8"));
  if (sheets) console.log(`sheets read: ${sheets.sheets.map((s: { name: string; rows: number }) => `${s.name} (${s.rows})`).join(", ")}`);
  const { rows, errors } = parsed;
  for (const e of errors.slice(0, 50)) console.error(`line ${e.line}: ${e.message}`);
  if (errors.length && !flag("allow-errors")) throw new Error(`${errors.length} invalid rows; fix the file or pass --allow-errors to skip them`);
  if (rows.length === 0) throw new Error("no rows");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL (owner connection) is required");
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    await c.query("BEGIN");
    const b = await c.query(`INSERT INTO hsn_import_batches (source, "sourceReference", "versionLabel", "fileSha256", "effectiveFrom", "isSample", "importedBy") VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [source, opt("ref") ?? null, version, sha, opt("effective-from") ?? null, flag("sample"), process.env.USER ?? "cli"]);
    const id = b.rows[0].id as string;
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500), vals: unknown[] = [];
      const ph = chunk.map((r, j) => { vals.push(id, r.code, r.description, r.kind, r.gstRateBp, r.effectiveFrom, r.effectiveTo); const o = j * 7; return `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7})`; });
      await c.query(`INSERT INTO hsn_import_staging ("batchId", code, description, kind, "gstRateBp", "effectiveFrom", "effectiveTo") VALUES ${ph.join(",")}`, vals);
    }
    const r = await c.query(`SELECT hsn_apply_import($1, $2) AS r`, [id, flag("retire-missing")]);
    await c.query("COMMIT");
    console.log(JSON.stringify({ batch: id, sha256: sha, rows: rows.length, skipped: errors.length, ...r.rows[0].r }));
  } catch (e) { await c.query("ROLLBACK"); throw e; } finally { await c.end(); }
}
main().catch((e) => { console.error((e as Error).message); process.exit(1); });
