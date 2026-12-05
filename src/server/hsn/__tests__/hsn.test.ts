import { describe, expect, it } from "vitest";
import { OutOfCandidatesError, classifierMessages, combine, parseJsonObject, descriptionQuality, fromRetrieval, validateModelChoice, type Candidate } from "@/server/hsn/ranking";
import { parseHsnCsv, splitCsv } from "@/server/hsn/csv";
import { expiryFor, isFresh, label, localCheck, namesMatch, outcomeFor } from "@/server/gstin/policy";
import { gstinCheckChar } from "@/lib/validation/india";

const cand = (code: string, score: number): Candidate => ({ id: `id-${code}`, code, description: `desc ${code}`, kind: "HSN", gstRateBp: null, score, textRank: score / 2, wordSimilarity: 0.5, codeMatch: false });

describe("description quality", () => {
  it("rejects empty or generic descriptions", () => {
    expect(descriptionQuality("x")).toEqual({ ok: false, reason: "TOO_SHORT" });
    expect(descriptionQuality("misc items 5 nos")).toEqual({ ok: false, reason: "TOO_GENERIC" });
    expect(descriptionQuality("Steel rod 10mm")).toEqual({ ok: true });
    expect(descriptionQuality("7214")).toEqual({ ok: true });
  });
});

describe("retrieval-only suggestion", () => {
  it("confident only with a clear margin", () => {
    const s = fromRetrieval([cand("7214", 1.4), cand("7213", 0.6)]);
    expect(s).toMatchObject({ uncertain: false, source: "retrieval" });
    expect(s.candidate?.code).toBe("7214");
    expect(s.confidence!).toBeGreaterThan(0.5);
    expect(s.confidence! <= 0.8).toBe(true);
  });
  it("close alternatives, weak matches and chapter-only codes are uncertain", () => {
    expect(fromRetrieval([cand("7214", 1.0), cand("7213", 0.95)]).reasons).toContain("CLOSE_ALTERNATIVES");
    expect(fromRetrieval([cand("7214", 0.3)]).reasons).toContain("WEAK_MATCH");
    expect(fromRetrieval([cand("72", 1.5)]).reasons).toContain("CHAPTER_LEVEL_ONLY");
    expect(fromRetrieval([])).toMatchObject({ candidate: null, uncertain: true, reasons: ["NO_CANDIDATES"] });
  });
});

describe("model ranking is constrained to retrieved candidates", () => {
  const cs = [cand("7214", 1.0), cand("7213", 0.9)];
  it("accepts a listed code", () => {
    expect(validateModelChoice({ code: "7213", confidence: 0.82, rationale: "coils" }, cs)).toEqual({ code: "7213", confidence: 0.82, rationale: "coils" });
  });
  it("rejects a code outside the candidate list", () => {
    expect(() => validateModelChoice({ code: "7308", confidence: 0.9, rationale: "" }, cs)).toThrow(OutOfCandidatesError);
    expect(() => validateModelChoice({ confidence: 0.9 }, cs)).toThrow(OutOfCandidatesError);
    expect(() => validateModelChoice({ code: "7214" }, cs)).toThrow(OutOfCandidatesError);
  });
  it("NONE means no suggestion; confidence is clamped", () => {
    expect(validateModelChoice({ code: "NONE", confidence: 0.1, rationale: "" }, cs)).toBeNull();
    expect(validateModelChoice({ code: "7214", confidence: 7, rationale: "" }, cs)?.confidence).toBe(1);
  });
  it("low model confidence stays uncertain; model failure falls back to retrieval", () => {
    expect(combine(cs, { code: "7213", confidence: 0.4, rationale: "?" }, undefined)).toMatchObject({ source: "model", uncertain: true });
    const f = combine(cs, null, "TIMEOUT");
    expect(f.source).toBe("retrieval");
    expect(f.reasons).toContain("MODEL_UNAVAILABLE:TIMEOUT");
    expect(combine(cs, "NONE")).toMatchObject({ candidate: null, uncertain: true });
  });
  it("the prompt lists only the candidate codes and sends no other data", () => {
    const m = classifierMessages("Steel rod 10mm", cs);
    expect(m[0].content).toContain("7214, 7213, NONE");
    expect(m[1].content).toMatch(/^Description: Steel rod 10mm/);
    expect(m).toHaveLength(2);
  });
  it("parses JSON answers wrapped in prose or code fences", () => {
    expect(parseJsonObject('```json\n{"code":"7214","confidence":0.7,"rationale":"rods"}\n```')).toEqual({ code: "7214", confidence: 0.7, rationale: "rods" });
    expect(parseJsonObject('Sure! {"code":"NONE","confidence":0.1,"rationale":"x"} hope that helps')).toMatchObject({ code: "NONE" });
    expect(parseJsonObject("no json here")).toBeNull();
  });
});

describe("HSN CSV import parsing", () => {
  it("handles BOM, quotes, aliases, kinds and rates", () => {
    const r = parseHsnCsv('﻿HSN Code,Description,GST Rate\n7214,"Bars and rods, of iron",18\n998314,"IT design ""and"" development",\n0901,Coffee,0.25\n');
    expect(r.errors).toEqual([]);
    expect(r.rows).toEqual([
      { code: "7214", description: "Bars and rods, of iron", kind: "HSN", gstRateBp: 1800, effectiveFrom: null, effectiveTo: null },
      { code: "998314", description: 'IT design "and" development', kind: "SAC", gstRateBp: null, effectiveFrom: null, effectiveTo: null },
      { code: "0901", description: "Coffee", kind: "HSN", gstRateBp: 25, effectiveFrom: null, effectiveTo: null },
    ]);
  });
  it("reports bad rows with line numbers instead of importing them", () => {
    const r = parseHsnCsv("code,description,effective_from\n72A4,x,\n7214,,\n7214,ok,2026-13-01x\n7214,ok,\n7214,dup,\n");
    expect(r.rows.map((x) => x.code)).toEqual(["7214"]);
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 4, 6]);
  });
  it("requires code and description columns", () => {
    expect(parseHsnCsv("a,b\n1,2").errors[0].message).toMatch(/header/);
    expect(splitCsv('a,"b\nc"\r\nd,e')).toEqual([["a", "b\nc"], ["d", "e"]]);
  });
});

describe("GSTIN verification policy", () => {
  const good = (() => { const b = "24AAACB2230M1Z"; return b + gstinCheckChar(b); })();
  it("local check is format + checksum + state code only", () => {
    expect(localCheck(good.toLowerCase())).toMatchObject({ normalized: good, formatValid: true, checksumValid: true, stateCode: "24", pan: "AAACB2230M" });
    expect(localCheck(good.slice(0, 14) + (good[14] === "A" ? "B" : "A")).problems).toEqual(["CHECKSUM"]);
    expect(localCheck("40AAACB2230M1Z5").problems).toContain("STATE_CODE");
    expect(localCheck("garbage").problems).toEqual(["FORMAT"]);
  });
  it("mock never counts as verified; errors are never cached", () => {
    expect(outcomeFor("ACTIVE", true, true)).toBe("MOCK_CHECKED");
    expect(outcomeFor("ACTIVE", false, true)).toBe("PROVIDER_VERIFIED");
    expect(outcomeFor("ACTIVE", false, false)).toBe("FAILED"); // legal name differs
    expect(outcomeFor("CANCELLED", false, true)).toBe("FAILED");
    expect(outcomeFor("ERROR", false, null)).toBe("NOT_VERIFIED");
    const t = new Date("2026-11-21T00:00:00Z");
    expect(expiryFor("ERROR", false, t)).toBeNull();
    expect(expiryFor("ACTIVE", false, t)?.toISOString()).toBe("2026-12-21T00:00:00.000Z");
    expect(expiryFor("ACTIVE", true, t)?.toISOString()).toBe("2026-11-22T00:00:00.000Z");
    expect(isFresh({ expiresAt: new Date("2026-11-22T00:00:00Z") }, t)).toBe(true);
    expect(isFresh({ expiresAt: null }, t)).toBe(false);
  });
  it("labels say exactly what was checked", () => {
    const now = new Date("2026-11-21T00:00:00Z"), at = new Date("2026-11-20T00:00:00Z");
    expect(label({ provider: "mock", isMock: true, outcome: "MOCK_CHECKED", registrationStatus: "ACTIVE", checkedAt: at, expiresAt: null }, now)).toMatch(/^MOCK result .*not an official verification/);
    expect(label({ provider: "local-format", isMock: false, outcome: "NOT_VERIFIED", registrationStatus: null, checkedAt: at, expiresAt: null }, now)).toMatch(/^Format and checksum only \(not verified\)/);
    expect(label({ provider: "gsp-x", isMock: false, outcome: "PROVIDER_VERIFIED", registrationStatus: "ACTIVE", checkedAt: at, expiresAt: new Date("2026-12-20") }, now)).toBe("Verified by gsp-x: ACTIVE · 2026-11-20");
  });
  it("legal names compare without punctuation and company suffixes", () => {
    expect(namesMatch("Beta Retail Pvt. Ltd.", "BETA RETAIL PRIVATE LIMITED")).toBe(true);
    expect(namesMatch("Beta Retail", "Beta Retailers")).toBe(false);
    expect(namesMatch(null, "x")).toBeNull();
  });
});
