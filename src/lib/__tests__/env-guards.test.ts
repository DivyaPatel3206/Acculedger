import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv, releaseGuards, type Env } from "../env";

const base = { NODE_ENV: "development", RAZORPAY_ALLOW_LIVE: false, PAYMENT_PROVIDER: "none", GSTIN_PROVIDER: "none", RAG_EMBEDDING_PROVIDER: undefined, FEATURE_FUNDING_ENABLED: false, FEATURE_INVESTMENT_ENABLED: false, INBOUND_EMAIL_PROVIDER: "none", ACCOUNT_AGGREGATOR_PROVIDER: "none", WHATSAPP_PROVIDER: "none", GSP_PROVIDER: "none" } as unknown as Env;
const env = (o: Partial<Record<keyof Env, unknown>>) => ({ ...base, ...o }) as Env;

describe("release guards", () => {
  it("refuse live Razorpay keys outside a production deployment (incl. Vercel previews)", () => {
    expect(releaseGuards(base, { RAZORPAY_KEY_ID: "rzp_live_abc123" })).toHaveLength(1);
    expect(releaseGuards(env({ NODE_ENV: "production" }), { RAZORPAY_KEY_ID: "rzp_live_abc123", VERCEL_ENV: "preview" })).toHaveLength(1);
    expect(releaseGuards(env({ NODE_ENV: "production", RAZORPAY_ALLOW_LIVE: true }), { RAZORPAY_KEY_ID: "rzp_live_abc123", VERCEL_ENV: "production" })).toEqual([]);
    expect(releaseGuards(base, { RAZORPAY_KEY_ID: "rzp_test_abc123" })).toEqual([]);
  });
  it("refuse development-only adapters in production and simulations in a production deployment", () => {
    expect(releaseGuards(env({ NODE_ENV: "production", PAYMENT_PROVIDER: "mock", GSTIN_PROVIDER: "mock", RAG_EMBEDDING_PROVIDER: "hash" }), {})).toHaveLength(3);
    expect(releaseGuards(env({ NODE_ENV: "production", FEATURE_FUNDING_ENABLED: true }), { VERCEL_ENV: "production" })).toHaveLength(1);
    expect(releaseGuards(env({ FEATURE_FUNDING_ENABLED: true }), {})).toEqual([]); // demo in development is allowed
  });
  it("Day 9: inbound email needs a domain and its secret; test inbox and mock aggregator are development-only", () => {
    expect(releaseGuards(env({ INBOUND_EMAIL_PROVIDER: "postmark" }), {})).toEqual([
      "INBOUND_EMAIL_DOMAIN is required when INBOUND_EMAIL_PROVIDER is set.", "INBOUND_EMAIL_WEBHOOK_SECRET is required for the inbound email webhook."]);
    expect(releaseGuards(env({ INBOUND_EMAIL_PROVIDER: "mailgun", INBOUND_EMAIL_DOMAIN: "in.example.com" }), {})).toEqual(["MAILGUN_WEBHOOK_SIGNING_KEY is required for INBOUND_EMAIL_PROVIDER=mailgun."]);
    expect(releaseGuards(env({ INBOUND_EMAIL_PROVIDER: "sendgrid", INBOUND_EMAIL_DOMAIN: "in.example.com", INBOUND_EMAIL_WEBHOOK_SECRET: "x".repeat(32) }), {})).toEqual([]);
    expect(releaseGuards(env({ NODE_ENV: "production", INBOUND_EMAIL_PROVIDER: "test", INBOUND_EMAIL_DOMAIN: "in.example.com", INBOUND_EMAIL_WEBHOOK_SECRET: "x".repeat(32), ACCOUNT_AGGREGATOR_PROVIDER: "mock" }), {})).toHaveLength(2);
  });
  it("Day 9: WhatsApp needs its full configuration; log mode is development-only", () => {
    expect(releaseGuards(env({ WHATSAPP_PROVIDER: "meta_cloud", WHATSAPP_API_VERSION: "v1.0" }), {})).toHaveLength(1);
    expect(releaseGuards(env({ NODE_ENV: "production", WHATSAPP_PROVIDER: "log" }), {})).toEqual(["WHATSAPP_PROVIDER=log is development-only."]);
  });
  it("Day 9: Setu needs its token and product instance", () => {
    expect(releaseGuards(env({ ACCOUNT_AGGREGATOR_PROVIDER: "setu", SETU_AA_BASE_URL: "https://fiu-sandbox.setu.co" }), {})).toHaveLength(1);
    expect(releaseGuards(env({ ACCOUNT_AGGREGATOR_PROVIDER: "setu", SETU_AA_BASE_URL: "https://fiu-sandbox.setu.co", SETU_AA_ACCESS_TOKEN: "t".repeat(20), SETU_AA_PRODUCT_INSTANCE_ID: "inst-1234" }), { VERCEL_ENV: "production" })).toEqual(["SETU_AA_BASE_URL points at the Setu sandbox in a production deployment."]);
  });
  it("messages never contain values", () => {
    for (const m of releaseGuards(base, { RAZORPAY_KEY_ID: "rzp_live_SECRETVALUE" })) expect(m).not.toContain("SECRETVALUE");
  });
});

describe("env parsing", () => {
  // Simple KEY=VALUE reader; good enough for .env.example (no quotes or multiline values).
  const readExample = () => {
    const out: Record<string, string> = {};
    for (const line of readFileSync(join(process.cwd(), ".env.example"), "utf8").split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m) out[m[1]!] = m[2]!.replace(/\s+#.*$/, "").trim();
    }
    return out;
  };
  const secrets = { BETTER_AUTH_SECRET: "x".repeat(44), FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") };

  it(".env.example validates once only the two required secrets are filled in", () => {
    const r = parseEnv({ ...readExample(), ...secrets });
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join("."))).toEqual([]);
  });
  it("blank optional keys count as unset, blank required keys still fail by name", () => {
    expect(parseEnv({ ...readExample(), ...secrets, GSTIN_PROVIDER_URL: "", CRON_SECRET: "  " }).success).toBe(true);
    const r = parseEnv({ ...readExample() });
    expect(r.success ? [] : r.error.issues.map((i) => i.path.join(".")).sort()).toEqual(["BETTER_AUTH_SECRET", "FIELD_ENCRYPTION_KEY"]);
  });
  it("a value that is set but malformed is still rejected", () => {
    expect(parseEnv({ ...readExample(), ...secrets, GSTIN_PROVIDER_URL: "not a url" }).success).toBe(false);
  });
});
