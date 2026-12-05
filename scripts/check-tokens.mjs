#!/usr/bin/env node
/**
 * Design-token guard (design spec, "Consistency"): components may not invent colours. Fails on raw hex, rgb()/rgba()
 * and Tailwind palette colours (bg-red-500, text-white…) in .tsx files. Colours live in src/app/globals.css.
 * Allowed: the brand files that must carry the logo colour, and Next.js metadata (themeColor needs literal values).
 * Usage: node scripts/check-tokens.mjs   (exit 1 when something is found)
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const ALLOW = new Set(["src/app/layout.tsx", "src/components/brand-mark.tsx", "src/components/intro-splash.tsx"]);
const RULES = [
  { name: "raw hex colour", re: /(?<![\w&])#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b(?![\w-])/g },
  { name: "rgb()/rgba()", re: /\brgba?\(/g },
  { name: "Tailwind palette colour", re: /\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide|shadow)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/g },
];
const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) { if (f !== "node_modules" && !f.startsWith(".")) walk(p); }
    else if (p.endsWith(".tsx")) files.push(p);
  }
})(join(ROOT, "src"));
let n = 0;
for (const f of files) {
  const rel = relative(ROOT, f);
  if (ALLOW.has(rel) || rel.includes("__tests__")) continue;
  const lines = readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, "").replace(/^\s*\*.*$/, ""); // ignore comments
    for (const r of RULES) for (const m of code.matchAll(r.re)) { n++; console.log(`${rel}:${i + 1}  ${r.name}: ${m[0]}`); }
  });
}
if (n) { console.log(`\n${n} colour(s) outside the design tokens. Use var(--…) from src/app/globals.css.`); process.exit(1); }
console.log(`Token check: ${files.length} files, no colours outside the design tokens.`);
