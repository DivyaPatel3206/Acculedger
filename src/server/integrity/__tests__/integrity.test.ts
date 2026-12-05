import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GENESIS, merkleProof, merkleRoot, sha256Hex, verifyChain, verifyProof, type ChainEntry } from "../merkle";
import { mockKyb, progress, rateSupplier, validateListing } from "@/server/funding/simulation";
import { gstinCheckChar, gstinChecksumOk } from "@/lib/validation/india";

/** Rows hashed by the PostgreSQL trigger (migration 0007) — proves the TS verifier agrees with the database. */
const FIXTURE: ChainEntry[] = JSON.parse(readFileSync(join(__dirname, "chain-fixture.json"), "utf8"));

describe("audit hash chain", () => {
  it("verifies a chain produced by PostgreSQL", () => {
    expect(FIXTURE[0].prevHash).toBe(GENESIS);
    expect(verifyChain(FIXTURE)).toEqual({ ok: true, checked: 3, head: FIXTURE[2].hash });
  });
  it("detects edited content, broken links, gaps and metadata swaps", () => {
    const edit = FIXTURE.map((e) => ({ ...e }));
    edit[1].canonical = edit[1].canonical.replace('"200"', '"201"');
    expect(verifyChain(edit)).toMatchObject({ ok: false, firstBadSeq: 2, reason: "content does not match its hash" });
    expect(verifyChain([FIXTURE[0], FIXTURE[2]])).toMatchObject({ ok: false, reason: "missing entry", firstBadSeq: 2 });
    const relinked = FIXTURE.map((e) => ({ ...e }));
    relinked[2].prevHash = "f".repeat(64);
    expect(verifyChain(relinked)).toMatchObject({ ok: false, firstBadSeq: 3 });
    expect(verifyChain(FIXTURE.slice(1), { expectPrev: "a".repeat(64) })).toMatchObject({ ok: false, reason: "broken link to previous entry" });
  });
  it("verifies a later segment given its predecessor's hash", () => {
    expect(verifyChain(FIXTURE.slice(1), { expectPrev: FIXTURE[0].hash }).ok).toBe(true);
  });
});

describe("Merkle batches", () => {
  const leaves = Array.from({ length: 7 }, (_, i) => sha256Hex(`leaf-${i}`));
  it("is deterministic and order-sensitive", () => {
    expect(merkleRoot(leaves)).toBe(merkleRoot([...leaves]));
    expect(merkleRoot(leaves)).not.toBe(merkleRoot([...leaves].reverse()));
    expect(merkleRoot([leaves[0]])).toBe(leaves[0]);
    expect(() => merkleRoot([])).toThrow();
    expect(() => merkleRoot(["xyz"])).toThrow();
  });
  it("produces inclusion proofs for every leaf (odd count included)", () => {
    const root = merkleRoot(leaves);
    leaves.forEach((l, i) => expect(verifyProof(l, merkleProof(leaves, i), root)).toBe(true));
    expect(verifyProof(sha256Hex("forged"), merkleProof(leaves, 2), root)).toBe(false);
  });
});

describe("simulated funding & investment", () => {
  const g = (s: string, pan: string) => { const b = `${s}${pan}1Z`; return b + gstinCheckChar(b); };
  it("rating is transparent and needs enough data", () => {
    const r = rateSupplier({ invoices: 10, disputed: 1, creditNotesPaise: 1000n, purchasedPaise: 100000n, paidOnTime: 8, paidLate: 2, gstinValid: true, openHighAlerts: 0, monthsActive: 12 });
    expect(r.sufficient).toBe(true);
    expect(r.factors.reduce((s, f) => s + f.weight, 0)).toBe(100);
    expect(r.stars).toBe(Math.round(r.points / 20));
    expect(rateSupplier({ invoices: 1, disputed: 0, creditNotesPaise: 0n, purchasedPaise: 0n, paidOnTime: 0, paidLate: 0, gstinValid: true, openHighAlerts: 0, monthsActive: 1 })).toMatchObject({ sufficient: false, stars: 3 });
    expect(r.note).toMatch(/not a credit rating/i);
  });
  it("mock KYB says it is a mock", () => {
    const ok = mockKyb({ legalName: "Acme Pvt Ltd", gstin: g("24", "AAACA1234A"), panLast4: "234A", gstinChecksumOk });
    expect(ok.status).toBe("MOCK_PASSED");
    expect(ok.disclaimer).toMatch(/NOT KYC/);
    expect(mockKyb({ legalName: "Acme", gstin: g("24", "AAACA1234A"), panLast4: "999Z", gstinChecksumOk }).status).toBe("MOCK_FAILED");
  });
  it("listing validation rejects promised returns and thin disclosures", () => {
    const base = { title: "Cold storage expansion", description: "Second cold room to extend shelf life for produce customers.", targetPaise: 50_000_00n, minCommitmentPaise: 1_000_00n, riskDisclosure: "Simulation only. Not an offer. Capital can be lost entirely; no return, liquidity or exit is promised.", closesOn: "2027-01-31" };
    expect(validateListing(base, "2026-11-21")).toEqual([]);
    expect(validateListing({ ...base, description: base.description + " Guaranteed 18% returns p.a." }, "2026-11-21")).toContain("Remove promises of returns, guarantees or assured outcomes.");
    expect(validateListing({ ...base, riskDisclosure: "Risky." }, "2026-11-21")).toHaveLength(1);
    expect(progress(25n, 100n)).toBe(25);
  });
});
