import { describe, expect, it } from "vitest";
import { Action, Actor, can, ROLE_VERBS, ORG_TYPE_RESOURCES } from "../permissions";
import { decryptField, encryptField } from "../crypto";
import { redact } from "../redact";
import { gstinCheckChar, gstinChecksumOk } from "@/lib/validation/india";
import { businessProfileSchema, registerSchema } from "@/lib/validation/schemas";

const ORG = "00000000-0000-4000-8000-00000000000a",
  OTHER = "00000000-0000-4000-8000-00000000000b",
  U = "00000000-0000-4000-8000-0000000000c1";
const member = (
  orgType: "RETAILER" | "SUPPLIER" | "INDUSTRY",
  role: "OWNER" | "ACCOUNTANT" | "STAFF",
): Actor => ({ userId: U, persona: orgType, membership: { orgId: ORG, role, orgType } });
const eng = (over = {}): Actor => ({
  userId: U,
  persona: "AUDITOR",
  engagement: {
    orgId: ORG,
    scopes: ["sales", "ledger"],
    periodStart: new Date("2025-04-01"),
    periodEnd: new Date("2026-03-31"),
    status: "ACTIVE",
    ...over,
  },
});

describe("permissions", () => {
  it("members only act inside their own org", () => {
    expect(can(member("RETAILER", "OWNER"), "sales:read", { orgId: ORG })).toBe(true);
    expect(can(member("RETAILER", "OWNER"), "sales:read", { orgId: OTHER })).toBe(false);
    expect(can(member("RETAILER", "OWNER"), "sales:read", {})).toBe(false);
  });
  it("role limits apply inside the org", () => {
    expect(can(member("RETAILER", "STAFF"), "sales:write", { orgId: ORG })).toBe(true);
    expect(can(member("RETAILER", "STAFF"), "gst:read", { orgId: ORG })).toBe(false);
    expect(can(member("RETAILER", "STAFF"), "members:manage", { orgId: ORG })).toBe(false);
    expect(can(member("RETAILER", "ACCOUNTANT"), "pan:read", { orgId: ORG })).toBe(true);
    expect(can(member("RETAILER", "ACCOUNTANT"), "pan:write", { orgId: ORG })).toBe(false);
    expect(can(member("RETAILER", "ACCOUNTANT"), "bank:read", { orgId: ORG })).toBe(false);
    expect(can(member("RETAILER", "OWNER"), "bank:read", { orgId: ORG })).toBe(true);
  });
  it("org type limits features regardless of role", () => {
    // Day 4: suppliers buy from industry, so they hold the buyer-side resources; industry does not.
    expect(can(member("SUPPLIER", "OWNER"), "purchases:read", { orgId: ORG })).toBe(true);
    expect(can(member("SUPPLIER", "OWNER"), "payables:read", { orgId: ORG })).toBe(true);
    expect(can(member("INDUSTRY", "OWNER"), "purchases:read", { orgId: ORG })).toBe(false);
    expect(can(member("INDUSTRY", "OWNER"), "payables:read", { orgId: ORG })).toBe(false);
    expect(can(member("RETAILER", "OWNER"), "purchases:read", { orgId: ORG })).toBe(true);
    expect(can(member("SUPPLIER", "STAFF"), "purchases:read", { orgId: ORG })).toBe(false);
    expect(can(member("INDUSTRY", "OWNER"), "reports:read", { orgId: ORG })).toBe(true);
  });
  it("no role grants anything outside its org type's feature set", () => {
    for (const t of Object.keys(ORG_TYPE_RESOURCES) as ("RETAILER" | "SUPPLIER" | "INDUSTRY")[])
      for (const role of ["OWNER", "ACCOUNTANT", "STAFF"] as const)
        for (const [res, verbs] of Object.entries(ROLE_VERBS[role]))
          for (const v of verbs ?? []) {
            const usable =
              ORG_TYPE_RESOURCES[t].includes(res) ||
              [
                "members",
                "business_profile",
                "pan",
                "bank",
                "audit_log",
                "audit_engagements",
              ].includes(res);
            expect(can(member(t, role), `${res}:${v}` as Action, { orgId: ORG })).toBe(usable);
          }
  });
  it("customers see only their own records, read-only", () => {
    const c: Actor = { userId: U, persona: "CUSTOMER" };
    expect(can(c, "own_invoices:read", { ownerUserId: U })).toBe(true);
    expect(can(c, "own_invoices:read", { ownerUserId: "someone-else" })).toBe(false);
    expect(can(c, "own_invoices:read", {})).toBe(false);
    expect(can(c, "own_invoices:write", { ownerUserId: U })).toBe(false);
    // accept/dispute an invoice addressed to them; nobody else's
    expect(can(c, "own_transactions:write", { ownerUserId: U })).toBe(true);
    expect(can(c, "own_transactions:write", { ownerUserId: "someone-else" })).toBe(false);
    expect(can(c, "own_payments:write", { ownerUserId: U })).toBe(false);
    expect(can(c, "sales:read", { orgId: ORG })).toBe(false);
  });
  it("auditors: engagement, scope, period, read-only, never PAN/bank/members", () => {
    expect(can(eng(), "sales:read", { orgId: ORG })).toBe(true);
    expect(can(eng(), "sales:read", { orgId: ORG, date: new Date("2025-06-01") })).toBe(true);
    expect(can(eng(), "sales:read", { orgId: ORG, date: new Date("2024-06-01") })).toBe(false);
    expect(can(eng(), "sales:read", { orgId: ORG, date: new Date("2026-03-31") })).toBe(true);
    expect(can(eng(), "sales:read", { orgId: OTHER })).toBe(false);
    expect(can(eng(), "purchases:read", { orgId: ORG })).toBe(false);
    expect(can(eng(), "sales:write", { orgId: ORG })).toBe(false);
    expect(can(eng({ scopes: ["pan", "bank", "members"] }), "pan:read", { orgId: ORG })).toBe(
      false,
    );
    expect(can(eng({ status: "REVOKED" }), "sales:read", { orgId: ORG })).toBe(false);
    expect(can({ userId: U, persona: "AUDITOR" }, "sales:read", { orgId: ORG })).toBe(false);
  });
  it("admins get platform actions only, never business records (even with a membership)", () => {
    const a: Actor = {
      userId: U,
      persona: "ADMIN",
      membership: { orgId: ORG, role: "OWNER", orgType: "RETAILER" },
    };
    expect(can(a, "platform_users:manage")).toBe(true);
    for (const x of [
      "sales:read",
      "pan:read",
      "bank:read",
      "ledger:read",
      "members:manage",
      "business_profile:read",
    ] as const)
      expect(can(a, x, { orgId: ORG })).toBe(false);
  });
  it("non-admins have no platform actions", () =>
    expect(can(member("RETAILER", "OWNER"), "platform_orgs:manage")).toBe(false));
});

describe("crypto + redaction", () => {
  const key = Buffer.alloc(32, 1).toString("base64");
  it("round-trips and uses a fresh IV", () => {
    const a = encryptField("ABCDE1234F", key),
      b = encryptField("ABCDE1234F", key);
    expect(a).not.toBe(b);
    expect(a).not.toContain("ABCDE");
    expect(decryptField(a, key)).toBe("ABCDE1234F");
  });
  it("detects tampering and wrong keys", () => {
    const e = encryptField("secret", key);
    const [v, iv, tag, ct] = e.split(".");
    expect(() => decryptField([v, iv, tag, ct.slice(0, -2) + "AA"].join("."), key)).toThrow();
    expect(() => decryptField(e, Buffer.alloc(32, 2).toString("base64"))).toThrow();
  });
  it("does not over-redact ordinary keys", () =>
    expect(redact({ company: "x", span: 1, footprint: 2 })).toEqual({
      company: "x",
      span: 1,
      footprint: 2,
    }));
  it("redacts sensitive keys deeply", () => {
    expect(
      redact({
        a: 1,
        password: "x",
        nested: { panEncrypted: "y", apiKey: "k", ok: "fine" },
        list: [{ token: "t" }],
      }),
    ).toEqual({
      a: 1,
      password: "[redacted]",
      nested: { panEncrypted: "[redacted]", apiKey: "[redacted]", ok: "fine" },
      list: [{ token: "[redacted]" }],
    });
  });
});

describe("validation", () => {
  const pan = "ABCDE1234F";
  const g14 = `24${pan}1Z`;
  const gstin = g14 + gstinCheckChar(g14);
  const base = {
    legalName: "Test Traders",
    businessType: "PROPRIETORSHIP",
    addressLine1: "1 MG Road",
    city: "Vadodara",
    stateCode: "24",
    pincode: "390001",
    contactEmail: "a@b.in",
    contactPhone: "9876543210",
  };
  it("GSTIN checksum", () => {
    expect(gstinChecksumOk(gstin)).toBe(true);
    expect(gstinChecksumOk(gstin.slice(0, 14) + (gstin[14] === "A" ? "B" : "A"))).toBe(false);
  });
  it("accepts a consistent profile", () =>
    expect(businessProfileSchema.safeParse({ ...base, gstin, pan }).success).toBe(true));
  it("rejects mismatched state / PAN / formats", () => {
    expect(businessProfileSchema.safeParse({ ...base, gstin, stateCode: "27" }).success).toBe(
      false,
    );
    expect(businessProfileSchema.safeParse({ ...base, gstin, pan: "PQRST6789K" }).success).toBe(
      false,
    );
    expect(businessProfileSchema.safeParse({ ...base, pan: "bad" }).success).toBe(false);
    expect(businessProfileSchema.safeParse({ ...base, contactPhone: "12345" }).success).toBe(false);
  });
  it("registration can never choose ADMIN and enforces password strength", () => {
    const ok = {
      name: "Asha",
      email: "ASHA@x.in",
      password: "Str0ngPassw0rd",
      persona: "RETAILER",
    };
    expect(registerSchema.safeParse(ok).success).toBe(true);
    expect(registerSchema.safeParse({ ...ok, persona: "ADMIN" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...ok, password: "short1A" }).success).toBe(false);
    expect(registerSchema.safeParse({ ...ok, password: "alllowercase123" }).success).toBe(false);
  });
});
