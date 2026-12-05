import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/server/db/client";
import { resolveActor } from "@/server/auth/actor";
import type { Actor } from "@/server/security/permissions";
import { createOrganization } from "@/server/services/organization.service";
import { changeAlertStatus, commentOnAlert, exportAlertReport, getAlert, listAlerts, runScan } from "@/server/audit/audit.service";
import { explainAlert } from "@/server/audit/ai-auditor.service";
import { loadGraph } from "@/server/audit/graph.service";
import { createIntegrityBatch, exportChain, getPassport, verifyAuditChain } from "@/server/integrity/integrity.service";
import { verifyChain } from "@/server/integrity/merkle";
import { createFundingRequest, listMarketplace } from "@/server/funding/funding.service";
import type { Generator } from "@/server/llm/providers";
import { gstinCheckChar } from "@/lib/validation/india";

/**
 * Day 7 flows through the services against real PostgreSQL + RLS. Runs when TEST_DATABASE_URL is set.
 * Records are seeded through the owner connection (the tests target audit/integrity logic, not OCR).
 */
const owner = process.env.TEST_DATABASE_URL ? createDb(process.env.TEST_DATABASE_URL) : (null as never);
const g = (s: string, pan: string) => { const b = `${s}${pan}1Z`; return b + gstinCheckChar(b); };
const profile = (state: string, pan: string, legalName: string) => ({ legalName, businessType: "PRIVATE_LIMITED", gstin: g(state, pan), pan, addressLine1: "1 Road", city: "Town", stateCode: state, pincode: "390001", contactEmail: `d7${pan}@x.in`, contactPhone: "9876543210" });
let A = "", aOwner: Actor, auditor: Actor, outsider: Actor;
const fakeGen = (text: string): Generator => ({ provider: "fake", model: "fake-1", stream: () => { throw new Error("unused"); }, complete: async () => ({ text, usage: { promptTokens: 10, completionTokens: 10 } }) });
const llm = (gen: Generator | null) => ({ generator: gen, embedder: null, problems: [], settings: {} as never });

describe.skipIf(!process.env.TEST_DATABASE_URL)("Day 7: audit intelligence, graph, passport, integrity, simulations", () => {
  let badId = "";
  beforeAll(async () => {
    const [u1, u2, u3] = await Promise.all([
      owner.user.create({ data: { name: "o", email: "d7o@x.in", persona: "RETAILER" } }),
      owner.user.create({ data: { name: "a", email: "d7a@x.in", persona: "AUDITOR" } }),
      owner.user.create({ data: { name: "x", email: "d7x@x.in", persona: "RETAILER" } }),
    ]);
    A = await createOrganization({ userId: u1.id, persona: "RETAILER" }, profile("24", "DSEVN1234A", "Seven Retail"));
    await createOrganization({ userId: u3.id, persona: "RETAILER" }, profile("27", "OTHER5678B", "Other Retail"));
    await owner.auditEngagement.create({ data: { orgId: A, auditorUserId: u2.id, periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-12-31"), scopes: ["sales", "risk", "audit_log", "documents"], status: "ACTIVE", grantedBy: u1.id } });
    [aOwner, auditor, outsider] = (await Promise.all([u1, u2, u3].map((u) => resolveActor(u.id)))) as Actor[];
    // a sales invoice whose line tax does not match its rate, and two copies of the same number for one customer
    const c = await owner.customer.create({ data: { orgId: A, name: "Ravi Traders" } });
    const mk = (number: string, taxOk: boolean) => owner.invoice.create({ data: {
      orgId: A, kind: "SALES", number, status: "ISSUED", issueDate: new Date("2026-10-01"), sellerGstin: g("24", "DSEVN1234A"), buyerName: "Ravi Traders", customerId: c.id, placeOfSupplyState: "24", createdBy: u1.id,
      subtotalPaise: 100000n, cgstPaise: taxOk ? 9000n : 10000n, sgstPaise: taxOk ? 9000n : 10000n, taxPaise: taxOk ? 18000n : 20000n, totalPaise: taxOk ? 118000n : 120000n,
      items: { create: [{ orgId: A, lineNo: 1, description: "Steel rod", quantity: 10, unitPricePaise: 10000n, taxRateBp: 1800, taxablePaise: 100000n, taxPaise: taxOk ? 18000n : 20000n, totalPaise: taxOk ? 118000n : 120000n }] },
    } });
    badId = (await mk("D7-1", false)).id;
    await mk("D7-2", true); await mk("d7 2", true);
  });
  afterAll(async () => { await owner?.$disconnect(); });

  it("scan raises explainable, rule-identified alerts and is idempotent", async () => {
    const r = await runScan(aOwner, A);
    expect(r.created).toBeGreaterThanOrEqual(2);
    expect((await runScan(aOwner, A)).created).toBe(0);
    const { rows, counts } = await listAlerts(aOwner, A);
    expect(rows.map((x) => x.ruleId)).toEqual(expect.arrayContaining(["GST.RATE", "DUP.INVOICE_NUMBER"]));
    expect(counts.HIGH + counts.MEDIUM).toBeGreaterThan(0);
    const rate = rows.find((x) => x.ruleId === "GST.RATE")!;
    const d = await getAlert(aOwner, A, rate.id);
    expect((d.alert.evidence as { facts: unknown[] }).facts.length).toBeGreaterThan(0);
    expect(d.alert.entityId).toBe(badId);
    expect(d.events[0].kind).toBe("DETECTED");
  });

  it("auditors investigate within scope; outsiders see nothing; records stay unchanged", async () => {
    const rate = (await listAlerts(auditor, A)).rows.find((x) => x.ruleId === "GST.RATE")!;
    await commentOnAlert(auditor, A, rate.id, "Requested the original invoice.");
    await expect(changeAlertStatus(auditor, A, rate.id, { to: "RESOLVED", note: "short", resolutionCode: "CORRECTED" })).rejects.toBeTruthy();
    await changeAlertStatus(auditor, A, rate.id, { to: "RESOLVED", note: "Credit note issued for the excess tax.", resolutionCode: "CORRECTED" });
    const d = await getAlert(aOwner, A, rate.id);
    expect(d.alert).toMatchObject({ status: "RESOLVED", resolvedBy: auditor.userId, resolutionCode: "CORRECTED" });
    expect(d.events.map((e) => e.kind)).toEqual(expect.arrayContaining(["COMMENT", "STATUS_CHANGED"]));
    await expect(listAlerts(outsider, A)).rejects.toBeTruthy();
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: badId } })).taxPaise).toBe(20000n);
    expect(await exportAlertReport(auditor, A)).toMatch(/^# AccuLedger audit alert report.*not findings of fraud/);
  });

  it("AI explanations are advisory, validated and recorded with model + prompt version", async () => {
    const dup = (await listAlerts(aOwner, A)).rows.find((x) => x.ruleId === "DUP.INVOICE_NUMBER")!;
    await expect(explainAlert(aOwner, A, dup.id, llm(null) as never)).rejects.toThrow(/No language model/);
    const ok = await explainAlert(aOwner, A, dup.id, llm(fakeGen(JSON.stringify({ summary: "Two invoices share a number.", benignExplanations: ["Re-issued copy"], missingEvidence: ["Original"], investigationSteps: ["Compare documents", "Ask the customer"] }))) as never);
    expect(ok).toMatchObject({ status: "OK", provider: "fake", model: "fake-1", promptVersion: "ai-auditor-v1" });
    const bad = await explainAlert(aOwner, A, dup.id, llm(fakeGen(JSON.stringify({ summary: "This is clearly fraud.", benignExplanations: [], missingEvidence: [], investigationSteps: ["x"] }))) as never);
    expect(bad.status).toBe("INVALID_RESPONSE");
    expect((await getAlert(aOwner, A, dup.id)).alert.status).toBe("OPEN");
  });

  it("graph is bounded and shows only direct relationships", async () => {
    const gr = await loadGraph(aOwner, A, { from: "2026-01-01", to: "2026-12-31" });
    expect(gr.nodes[0].kind).toBe("SELF");
    expect(gr.nodes).toHaveLength(2);
    expect(gr.edges[0]).toMatchObject({ count: 3, flagged: true });
  });

  it("passport links states and integrity verifies; chain export verifies offline", async () => {
    const p = await getPassport(aOwner, A, badId);
    expect(p.integrity.fingerprint?.matches).toBe(true);
    expect(p.integrity.chain?.ok).toBe(true);
    expect(p.alerts?.length).toBeGreaterThan(0);
    expect(p.trail?.some((t) => t.action === "integrity.invoice_snapshot")).toBe(true);
    const v = await verifyAuditChain(aOwner, A);
    expect(v.ok).toBe(true);
    const b = await createIntegrityBatch(aOwner, A);
    expect(b.rootHash).toMatch(/^[0-9a-f]{64}$/);
    const links = await exportChain(auditor, A);
    expect(links.format).toBe("acculedger-audit-chain-links-v1");
    expect(links.entries.every((e) => !("canonical" in e))).toBe(true);
    const bundle = await exportChain(aOwner, A);
    expect(verifyChain(bundle.entries as never).ok).toBe(true);
    expect((await verifyAuditChain(aOwner, A)).batches.every((x) => x.ok)).toBe(true);
  });

  it("funding and investments are disabled by default", async () => {
    await expect(createFundingRequest(aOwner, A, { title: "x", amountPaise: 100n, purpose: "Working capital for festival stock" })).rejects.toThrow(/disabled/);
    expect((await listMarketplace(aOwner, A)).listings).toEqual([]);
  });
});
