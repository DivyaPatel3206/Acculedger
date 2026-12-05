import "server-only";
import type { Prisma } from "@prisma/client";
import { withTenant, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { getRanker, RankerError, type HsnRanker } from "./classifier";
import { rememberedCodes, normaliseDescription } from "./reuse";
import { commonHits, search } from "./typeahead";
import { hsnIndex } from "./typeahead.service";
import { combine, descriptionQuality, fromRetrieval, type Candidate, type ModelChoice } from "./ranking";

/**
 * HSN/SAC assistance. Retrieval from the stored master (hsn_search), optional model ranking constrained to the
 * retrieved candidates, evidence stored with every suggestion, and a human confirmation that is the only thing
 * that sets a product's HSN. Every failure path still returns candidates (or a reason) so the user can pick manually.
 */
const json = (v: unknown) => v as Prisma.InputJsonValue;
async function retrieve(tx: Tx, q: string, limit: number): Promise<Candidate[]> {
  const rows = await tx.$queryRaw<{ id: string; code: string; description: string; kind: string; gstRateBp: number | null; textRank: number; wordSimilarity: number; codeMatch: boolean; score: number }[]>`SELECT * FROM hsn_search(${q}, ${limit}::int)`;
  return rows.map((r) => ({ ...r, score: Number(r.score), textRank: Number(r.textRank), wordSimilarity: Number(r.wordSimilarity) }));
}
export async function masterStatus(tx: Tx) {
  const b = await tx.hsnImportBatch.findFirst({ where: { status: "APPLIED" }, orderBy: { appliedAt: "desc" }, select: { versionLabel: true, source: true, isSample: true, appliedAt: true, effectiveFrom: true } });
  return b ?? null;
}

/** Manual search (for the "choose another code" box). */
export async function searchHsn(actor: Actor, orgId: string, q: string) {
  assertCan(actor, "products:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    // Day 9: binary-search index first (codes and word prefixes); full-text search only when it finds nothing.
    const fast = q.trim() ? search(await hsnIndex(tx), q, 15).filter((h) => !h.builtIn) : [];
    const candidates: (Candidate & { path?: { code: string; description: string }[] })[] = fast.length
      ? fast.map((h) => ({ id: h.id, code: h.code, description: h.description, kind: h.kind, gstRateBp: null, score: Math.min(1, h.score / 13), textRank: 0, wordSimilarity: 0, codeMatch: /^\d/.test(q.trim()), path: h.path }))
      : q.trim().length >= 2 ? await retrieve(tx, q.slice(0, 200), 15) : [];
    return { candidates, master: await masterStatus(tx) };
  });
}

export type SuggestResult = {
  suggestionId: string; candidates: Candidate[]; suggestedId: string | null; confidence: number | null; uncertain: boolean;
  reasons: string[]; rationale: string | null; source: "retrieval" | "model"; master: Awaited<ReturnType<typeof masterStatus>>;
};
export async function suggestHsn(actor: Actor, orgId: string, input: { description: string; productId?: string | null }, ranker: HsnRanker | null = getRanker()): Promise<SuggestResult> {
  assertCan(actor, "products:write", { orgId });
  const description = input.description.trim().slice(0, 500);
  // Retrieval first (short transaction), the optional model call outside any transaction.
  const pre = await withTenant(ctxFor(actor, orgId), async (tx) => {
    if (input.productId && !(await tx.product.findFirst({ where: { id: input.productId, orgId }, select: { id: true } }))) throw new NotFoundDbError("product not found");
    const master = await masterStatus(tx);
    const quality = descriptionQuality(description);
    return { master, quality, candidates: quality.ok && master ? await retrieve(tx, description, 8) : [] };
  });
  let model: ModelChoice | "NONE" | null = null, modelError: string | undefined;
  if (ranker && pre.candidates.length > 1) {
    try { model = await ranker.rank(description, pre.candidates); }
    catch (e) { modelError = e instanceof RankerError ? e.code : "ERROR"; }
  }
  const s = !pre.quality.ok ? { ...fromRetrieval([]), reasons: [pre.quality.reason!] }
    : !pre.master ? { ...fromRetrieval([]), reasons: ["NO_MASTER_DATA"] }
    : combine(pre.candidates, model, modelError);
  // Day 9: an everyday name ("shoes") puts its heading(s) from the master first; the person still chooses.
  const everyday = pre.master ? await withTenant(ctxFor(actor, orgId), async (tx) => commonHits(await hsnIndex(tx), description, 4).filter((h) => !h.builtIn)) : [];
  if (everyday.length) {
    const lead = everyday.map((h): Candidate => ({ id: h.id, code: h.code, description: h.description, kind: h.kind, gstRateBp: null, score: 1, textRank: 0, wordSimilarity: 1, codeMatch: false }));
    pre.candidates = [...lead, ...pre.candidates.filter((c) => !lead.some((l) => l.id === c.id))].slice(0, 10);
    if (!s.candidate || s.uncertain) Object.assign(s, { candidate: lead[0], confidence: null, uncertain: everyday.length > 1, reasons: everyday.length > 1 ? ["EVERYDAY_NAME_SEVERAL"] : [], rationale: `"${everyday[0].matchedName}" is usually classified under heading ${everyday[0].code}; check the material and use.` });
  }
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const row = await tx.hsnSuggestion.create({
      data: {
        orgId, productId: input.productId ?? null, description, query: description, hsnCodeId: s.candidate?.id ?? null,
        candidates: json(pre.candidates.map((c) => ({ id: c.id, code: c.code, description: c.description, kind: c.kind, score: c.score, textRank: c.textRank, wordSimilarity: c.wordSimilarity }))),
        source: s.source === "model" ? "ai" : "rule", confidence: s.confidence, rationale: s.rationale, uncertain: s.uncertain,
        model: s.source === "model" || modelError ? ranker?.model ?? null : null, promptVersion: ranker?.promptVersion ?? null,
        errorCode: [!pre.quality.ok ? pre.quality.reason : null, !pre.master ? "NO_MASTER_DATA" : null, modelError ? `MODEL_${modelError}` : null].filter(Boolean).join(",") || null,
      },
      select: { id: true },
    });
    return { suggestionId: row.id, candidates: pre.candidates, suggestedId: s.candidate?.id ?? null, confidence: s.confidence, uncertain: s.uncertain, reasons: s.reasons, rationale: s.rationale, source: s.source, master: pre.master };
  });
}

/**
 * The human decision. Any ACTIVE code may be chosen (from the candidates or a manual search); choosing a different
 * code than suggested is recorded as CORRECTED. Only this sets products.hsnCodeId. The GST rate is NOT changed here.
 */
export async function confirmHsn(actor: Actor, orgId: string, suggestionId: string, chosenCodeId: string) {
  assertCan(actor, "products:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const sg = await tx.hsnSuggestion.findFirst({ where: { id: suggestionId, orgId }, select: { id: true, status: true, hsnCodeId: true, productId: true } });
    if (!sg) throw new NotFoundDbError("suggestion not found");
    if (sg.status !== "PENDING") throw new RuleError("This suggestion was already decided.", "23514");
    const code = await tx.hsnCode.findUnique({ where: { id: chosenCodeId }, select: { id: true, code: true, status: true, gstRateBp: true, description: true } });
    if (!code || code.status !== "ACTIVE") throw new RuleError("Choose an active HSN/SAC code.", "22023");
    await tx.hsnSuggestion.update({ where: { id: sg.id }, data: { status: sg.hsnCodeId === code.id ? "ACCEPTED" : "CORRECTED", confirmedCodeId: code.id, decidedBy: actor.userId, decidedAt: new Date() } });
    if (sg.productId) await tx.product.update({ where: { id: sg.productId }, data: { hsnCodeId: code.id, hsnConfirmedBy: actor.userId, hsnConfirmedAt: new Date() } });
    await recordAudit(tx, { orgId, actor, action: "hsn.confirmed", entityType: sg.productId ? "product" : "hsn_suggestion", entityId: sg.productId ?? sg.id, after: { code: code.code, matchedSuggestion: sg.hsnCodeId === code.id } });
    return { code: code.code, description: code.description, gstRateBp: code.gstRateBp };
  });
}
export async function rejectHsn(actor: Actor, orgId: string, suggestionId: string) {
  assertCan(actor, "products:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const r = await tx.hsnSuggestion.updateMany({ where: { id: suggestionId, orgId, status: "PENDING" }, data: { status: "REJECTED", decidedBy: actor.userId, decidedAt: new Date() } });
    if (!r.count) throw new NotFoundDbError("suggestion not found");
  });
}

/** Products with their confirmed code, flagging codes retired by a later master import. */
export async function productsWithHsn(actor: Actor, orgId: string) {
  assertCan(actor, "products:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => ({
    master: await masterStatus(tx),
    products: await tx.product.findMany({ where: { orgId }, orderBy: { name: "asc" }, take: 200, select: { id: true, sku: true, name: true, gstRateBp: true, hsnConfirmedAt: true, hsnCode: { select: { id: true, code: true, description: true, status: true, gstRateBp: true } } } }),
  }));
}

/**
 * The organization's own HSN labels: every suggestion a person accepted or corrected, with what was suggested and
 * the candidates shown. Used to measure suggestion quality (hsn/eval.ts) and exportable as training/evaluation data.
 * Descriptions are the organization's product text; nothing leaves the organization except through its own export.
 */
export async function hsnLabels(actor: Actor, orgId: string, take = 2000) {
  assertCan(actor, "products:read", { orgId });
  const rows = await withTenant(ctxFor(actor, orgId), (tx) =>
    tx.hsnSuggestion.findMany({
      where: { orgId, status: { in: ["ACCEPTED", "CORRECTED"] }, confirmedCodeId: { not: null } },
      orderBy: { decidedAt: "desc" },
      take,
      select: { description: true, source: true, status: true, decidedAt: true, candidates: true, hsnCode: { select: { code: true } }, confirmedCode: { select: { code: true } } },
    }),
  );
  const codesOf = (c: unknown) => (Array.isArray(c) ? c.map((x) => (x && typeof x === "object" && "code" in x ? String((x as { code: unknown }).code) : null)).filter((x): x is string => !!x) : []);
  return rows.map((r) => ({
    description: r.description, source: r.source, status: r.status, decidedAt: r.decidedAt,
    suggested: r.hsnCode?.code ?? null, confirmed: r.confirmedCode!.code, candidates: codesOf(r.candidates),
  }));
}

/**
 * Day 9: products without an HSN code whose name matches a product text a person already decided (accepted or
 * corrected) in this business. Only codes that are still ACTIVE are offered.
 */
async function rememberedFor(tx: Tx, orgId: string) {
  const decided = await tx.hsnSuggestion.findMany({ where: { orgId, status: { in: ["ACCEPTED", "CORRECTED"] }, confirmedCodeId: { not: null }, decidedAt: { not: null } }, select: { description: true, confirmedCodeId: true, decidedAt: true }, orderBy: { decidedAt: "desc" }, take: 5000 });
  const confirmedProducts = await tx.product.findMany({ where: { orgId, hsnCodeId: { not: null }, hsnConfirmedAt: { not: null } }, select: { name: true, hsnCodeId: true, hsnConfirmedAt: true }, take: 5000 });
  const memory = rememberedCodes([
    ...decided.map((d) => ({ description: d.description, codeId: d.confirmedCodeId!, decidedAt: d.decidedAt! })),
    ...confirmedProducts.map((p) => ({ description: p.name, codeId: p.hsnCodeId!, decidedAt: p.hsnConfirmedAt! })),
  ]);
  const open = await tx.product.findMany({ where: { orgId, hsnCodeId: null }, select: { id: true, name: true }, take: 2000 });
  const codeIds = [...new Set(open.map((p) => memory.get(normaliseDescription(p.name))).filter((x): x is string => !!x))];
  const active = new Map((await tx.hsnCode.findMany({ where: { id: { in: codeIds }, status: "ACTIVE" }, select: { id: true, code: true } })).map((c) => [c.id, c.code]));
  return open.flatMap((p) => { const id = memory.get(normaliseDescription(p.name)); return id && active.has(id) ? [{ productId: p.id, name: p.name, codeId: id, code: active.get(id)! }] : []; });
}

export async function rememberedHsnMatches(actor: Actor, orgId: string) {
  assertCan(actor, "products:read", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) => rememberedFor(tx, orgId));
}

/** A person applies the remembered codes in one step; they become the confirmer, and each product is audited. */
export async function applyRememberedHsn(actor: Actor, orgId: string) {
  assertCan(actor, "products:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const matches = await rememberedFor(tx, orgId);
    for (const m of matches) {
      const r = await tx.product.updateMany({ where: { id: m.productId, orgId, hsnCodeId: null }, data: { hsnCodeId: m.codeId, hsnConfirmedBy: actor.userId, hsnConfirmedAt: new Date() } });
      if (r.count) await recordAudit(tx, { orgId, actor, action: "hsn.reused", entityType: "product", entityId: m.productId, after: { code: m.code, reason: "same product text confirmed before" } });
    }
    return { applied: matches.length };
  });
}
