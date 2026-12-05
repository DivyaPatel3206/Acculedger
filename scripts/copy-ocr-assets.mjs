// Copies the on-device bill reader's engine files into public/ocr so browsers load them from this site, never a CDN:
//   public/ocr/worker.min.js         tesseract.js worker
//   public/ocr/core/*                tesseract.js-core WebAssembly builds (the browser picks the one it supports)
//   public/ocr/lang/eng.traineddata.gz  English "best_int" model (same as the server)
//   public/ocr/pdf.worker.min.mjs    pdf.js worker
// Runs after install and before build (package.json). Safe to run again. Missing packages → warning, not failure:
// the app still works, and bills are then read on the server (OCR_SERVER_MODE).
import { createRequire } from "node:module";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = path.join(root, "public", "ocr");
const req = createRequire(path.join(root, "package.json"));
const dirOf = (pkg, from = req) => path.dirname(from.resolve(`${pkg}/package.json`));
let ok = true;
const copy = (src, dst) => {
  if (!existsSync(src)) { console.warn(`[ocr-assets] missing ${path.relative(root, src)}`); ok = false; return; }
  mkdirSync(path.dirname(dst), { recursive: true });
  cpSync(src, dst);
};
try {
  rmSync(out, { recursive: true, force: true });
  const tjs = dirOf("tesseract.js");
  copy(path.join(tjs, "dist", "worker.min.js"), path.join(out, "worker.min.js"));
  // tesseract.js-core is a dependency of tesseract.js (with pnpm it is not hoisted), so resolve it from there.
  const core = dirOf("tesseract.js-core", createRequire(path.join(tjs, "package.json")));
  for (const f of readdirSync(core).filter((f) => /^tesseract-core.*\.(js|wasm)$/.test(f))) copy(path.join(core, f), path.join(out, "core", f));
  copy(path.join(dirOf("@tesseract.js-data/eng"), "4.0.0_best_int", "eng.traineddata.gz"), path.join(out, "lang", "eng.traineddata.gz"));
  const pdf = dirOf("pdfjs-dist");
  copy(path.join(pdf, "build", "pdf.worker.min.mjs"), path.join(out, "pdf.worker.min.mjs"));
} catch (e) {
  console.warn(`[ocr-assets] ${e.message}`);
  ok = false;
}
console.log(ok ? "[ocr-assets] on-device reader files copied to public/ocr" : "[ocr-assets] some files are missing: bills will be read on the server");
