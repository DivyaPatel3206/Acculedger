import "server-only";
import { z } from "zod";

const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Owner/migration connection. Used by the Prisma CLI only, never by the running app. */
  DATABASE_URL: z.string().url(),
  /** Runtime connection as the RLS-subject role `acculedger_app` (must NOT be a superuser). */
  APP_DATABASE_URL: z.string().url(),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.string().url().default("http://localhost:3000"),
  /** base64 of 32 random bytes: openssl rand -base64 32 */
  FIELD_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, "base64").length === 32, "must be base64 of 32 bytes"),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  AWS_REGION: z.string().default("ap-south-1"),
  S3_BUCKET: z.string().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  /** Buyer sync: require a PROVIDER_VERIFIED buyer profile before sharing an invoice. No provider exists yet, so off by default. */
  SYNC_REQUIRE_PROVIDER_VERIFIED_BUYER: flag,
  /**
   * Email: "test" = in-memory outbox, nothing leaves the server (default outside production); "none" = in-app only
   * (default in production); "log" = logs a line per message (no content); "resend" = real delivery via Resend.
   */
  EMAIL_PROVIDER: z.enum(["none", "log", "test", "resend"]).optional(),
  EMAIL_FROM: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  /** Payments. "mock" = simulated checkout (development only, no money moves). Razorpay keys must be test keys unless RAZORPAY_ALLOW_LIVE. */
  PAYMENT_PROVIDER: z.enum(["none", "mock", "razorpay", "cashfree"]).default("none"),
  RAZORPAY_ALLOW_LIVE: flag,
  CASHFREE_APP_ID: z.string().optional(),
  CASHFREE_SECRET_KEY: z.string().optional(),
  MOCK_PAYMENT_WEBHOOK_SECRET: z.string().default("dev-only-mock-webhook-secret"),
  PAYMENT_ORDER_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(30),
  PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(8000),
  /** GSTIN verification: "none" = format/checksum only; "mock" = labelled mock (non-production); "http" = third-party GSP adapter. */
  GSTIN_PROVIDER: z.enum(["none", "mock", "http"]).default("none"),
  GSTIN_PROVIDER_NAME: z.string().optional(),
  GSTIN_PROVIDER_URL: z.string().url().optional(),
  GSTIN_PROVIDER_API_KEY: z.string().optional(),
  /**
   * Bills by email (Day 9). "none" = off; "test" = local/dev webhook guarded by INBOUND_EMAIL_WEBHOOK_SECRET (non-production);
   * "sendgrid" | "postmark" = HTTP basic auth on the webhook URL (password INBOUND_EMAIL_WEBHOOK_SECRET);
   * "mailgun" = HMAC signature with MAILGUN_WEBHOOK_SIGNING_KEY. Addresses look like bills+<token>@INBOUND_EMAIL_DOMAIN.
   */
  INBOUND_EMAIL_PROVIDER: z.enum(["none", "test", "sendgrid", "mailgun", "postmark"]).default("none"),
  INBOUND_EMAIL_DOMAIN: z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i).optional(),
  INBOUND_EMAIL_WEBHOOK_SECRET: z.string().min(24).optional(),
  MAILGUN_WEBHOOK_SIGNING_KEY: z.string().min(16).optional(),
  /**
   * WhatsApp payment reminders (Day 9): "none" | "log" (development: records attempts, sends nothing) | "meta_cloud"
   * (WhatsApp Business Cloud API; needs an approved utility template with 4 body parameters: invoice number, seller,
   * due date, amount). No API version or template name is built in.
   */
  WHATSAPP_PROVIDER: z.enum(["none", "log", "meta_cloud"]).default("none"),
  WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.\d+$/).optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d{5,20}$/).optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().min(20).optional(),
  WHATSAPP_REMINDER_TEMPLATE: z.string().regex(/^[a-z0-9_]{1,512}$/).optional(),
  WHATSAPP_TEMPLATE_LANGUAGE: z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/).default("en"),
  /**
   * Sign-in codes by SMS (Phase 3): "none" (default; phone sign-in is hidden) | "log" (development only: the code is
   * printed in the server console, nothing is sent) | "msg91" (MSG91 Flow API with a DLT-registered OTP template; live
   * delivery has NOT been tested here).
   */
  SMS_PROVIDER: z.enum(["none", "log", "msg91"]).default("none"),
  MSG91_AUTH_KEY: z.string().min(10).optional(),
  MSG91_OTP_TEMPLATE_ID: z.string().regex(/^[A-Za-z0-9]{8,40}$/).optional(),
  /** Public bill links for buyers (Phase 3): days a link stays open. */
  BILL_LINK_DAYS: z.coerce.number().int().min(1).max(365).default(60),
  /** GSP for GST returns (Day 9): "none" (default) or "mock" (development; saves nothing anywhere). There is no live GSP adapter and no filing. */
  GSP_PROVIDER: z.enum(["none", "mock"]).default("none"),
  /**
   * Bank account connection through an Account Aggregator: "none" (default) | "mock" (labelled sample data, development
   * only) | "setu" (Setu AA Gateway, FIU side; untested here). Sandbox base URL by default.
   */
  ACCOUNT_AGGREGATOR_PROVIDER: z.enum(["none", "mock", "setu"]).default("none"),
  SETU_AA_BASE_URL: z.string().url().refine((u) => u.startsWith("https://"), "must be https").default("https://fiu-sandbox.setu.co"),
  SETU_AA_ACCESS_TOKEN: z.string().min(16).optional(),
  SETU_AA_PRODUCT_INSTANCE_ID: z.string().min(8).optional(),
  INBOUND_EMAIL_MAX_ATTACHMENT_MB: z.coerce.number().int().min(1).max(25).default(10),
  /** HSN: let the configured RAG generation model rank retrieved candidates (needs RAG_PROVIDER, RAG_BASE_URL, RAG_GENERATION_MODEL). */
  FEATURE_HSN_AI_RANKING: flag,
  /**
   * Financial assistant (RAG). Locally hosted / open-source models only; no model name is built in.
   * RAG_PROVIDER: "ollama" | "openai_compatible" (vLLM, llama.cpp server, LM Studio, LocalAI…) | "none" (extractive answers).
   * RAG_EMBEDDING_PROVIDER defaults to RAG_PROVIDER ("hash" = development-only feature hashing; "none" = keyword search only).
   */
  RAG_PROVIDER: z.enum(["ollama", "openai_compatible", "none"]).default("none"),
  RAG_EMBEDDING_PROVIDER: z.enum(["ollama", "openai_compatible", "hash", "none"]).optional(),
  RAG_BASE_URL: z.string().url().optional(),
  RAG_API_KEY: z.string().optional(),
  RAG_GENERATION_MODEL: z.string().min(1).optional(),
  RAG_EMBEDDING_MODEL: z.string().min(1).optional(),
  RAG_TOP_K: z.coerce.number().int().min(1).max(20).default(6),
  RAG_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.35),
  RAG_MAX_CONTEXT_TOKENS: z.coerce.number().int().min(256).max(32000).default(3000),
  RAG_MAX_ANSWER_TOKENS: z.coerce.number().int().min(64).max(4000).default(700),
  RAG_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(45000),
  /** Usage controls. */
  AI_USER_MESSAGES_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(8),
  AI_ORG_DAILY_MESSAGES: z.coerce.number().int().min(1).default(300),
  AI_ORG_DAILY_TOKENS: z.coerce.number().int().min(1000).default(400000),
  /** Scheduled jobs (/api/jobs/*) require "Authorization: Bearer <CRON_SECRET>". Jobs are disabled when unset. */
  CRON_SECRET: z.string().min(32).optional(),
  APP_TIMEZONE: z.string().default("Asia/Kolkata"),
  /** Free hosting: run the frequent "payments" job only in these hours of APP_TIMEZONE, e.g. "9-21". Unset = always. */
  JOBS_ACTIVE_HOURS: z.string().regex(/^\s*\d{1,2}\s*-\s*\d{1,2}\s*$/).optional(),
  /**
   * Where uploaded bills are read. Bills are normally read on the person's own device (browser OCR); the server reads
   * only those that arrive without a device reading (inbound email, an old browser, a device that gave up).
   * full = the server reads anything (needs a long-running server); images = only single photos, no scanned PDFs
   * (fits a free serverless plan); off = the server never reads (the person is asked to type the bill in).
   */
  OCR_SERVER_MODE: z.enum(["full", "images", "off"]).default("full"),
  FEATURE_FUNDING_ENABLED: flag,
  FEATURE_INVESTMENT_ENABLED: flag,
  FEATURE_EXTERNAL_INTEGRITY_ANCHORING: flag,
});

export type Env = z.infer<typeof schema>;

/**
 * `KEY=` lines in .env (as shipped in .env.example) arrive as "". Treat a blank value
 * as "not set" so optional keys fall back to their defaults instead of failing
 * `.url()` / `.min()` checks. Required keys left blank still fail, by name.
 */
export function withoutBlankValues(src: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(src)) if (v !== undefined && v.trim() !== "") out[k] = v;
  return out;
}

/** Validate a raw environment (blank values treated as unset). Used by getEnv and tests. */
export function parseEnv(raw: Record<string, string | undefined>) {
  return schema.safeParse(withoutBlankValues(raw));
}

let cached: Env | undefined;
/** Validated server-only environment. Throws a readable error listing invalid keys (never values). */
export function getEnv(): Env {
  if (cached) return cached;
  const parsed = parseEnv(process.env);
  if (!parsed.success) {
    const keys = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment configuration. Check: ${keys}`);
  }
  const unsafe = releaseGuards(parsed.data, process.env);
  if (unsafe.length) throw new Error(`Unsafe environment configuration: ${unsafe.join(" ")}`);
  return (cached = parsed.data);
}

/**
 * Release guards (Day 8): live payment keys and real funding/investment flags are refused outside a production
 * deployment, and a production deployment refuses development-only adapters. Messages name keys, never values.
 */
export function releaseGuards(e: Env, raw: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  const deployedProd = e.NODE_ENV === "production" && (raw.VERCEL_ENV === undefined || raw.VERCEL_ENV === "production");
  const liveKey = (raw.RAZORPAY_KEY_ID ?? "").startsWith("rzp_live_");
  if ((liveKey || e.RAZORPAY_ALLOW_LIVE) && !deployedProd) out.push("Live Razorpay keys/RAZORPAY_ALLOW_LIVE are not allowed in development, test or preview.");
  if (e.NODE_ENV === "production") {
    if (e.PAYMENT_PROVIDER === "mock") out.push("PAYMENT_PROVIDER=mock is development-only.");
    if (e.GSTIN_PROVIDER === "mock") out.push("GSTIN_PROVIDER=mock is development-only.");
    if (e.RAG_EMBEDDING_PROVIDER === "hash") out.push("RAG_EMBEDDING_PROVIDER=hash is development-only.");
    if (e.GSP_PROVIDER === "mock") out.push("GSP_PROVIDER=mock is development-only.");
    if (e.WHATSAPP_PROVIDER === "log") out.push("WHATSAPP_PROVIDER=log is development-only.");
    if (e.ACCOUNT_AGGREGATOR_PROVIDER === "mock") out.push("ACCOUNT_AGGREGATOR_PROVIDER=mock is development-only.");
    if (e.INBOUND_EMAIL_PROVIDER === "test") out.push("INBOUND_EMAIL_PROVIDER=test is development-only.");
    if (e.SMS_PROVIDER === "log") out.push("SMS_PROVIDER=log is development-only (it prints sign-in codes).");
  }
  if (e.SMS_PROVIDER === "msg91" && !(e.MSG91_AUTH_KEY && e.MSG91_OTP_TEMPLATE_ID)) out.push("MSG91_AUTH_KEY and MSG91_OTP_TEMPLATE_ID are required for SMS_PROVIDER=msg91.");
  if (e.ACCOUNT_AGGREGATOR_PROVIDER === "setu" && !(e.SETU_AA_ACCESS_TOKEN && e.SETU_AA_PRODUCT_INSTANCE_ID))
    out.push("SETU_AA_ACCESS_TOKEN and SETU_AA_PRODUCT_INSTANCE_ID are required for ACCOUNT_AGGREGATOR_PROVIDER=setu.");
  if (e.ACCOUNT_AGGREGATOR_PROVIDER === "setu" && e.SETU_AA_BASE_URL.includes("sandbox") && raw.VERCEL_ENV === "production")
    out.push("SETU_AA_BASE_URL points at the Setu sandbox in a production deployment.");
  if (e.WHATSAPP_PROVIDER === "meta_cloud" && !(e.WHATSAPP_API_VERSION && e.WHATSAPP_PHONE_NUMBER_ID && e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_REMINDER_TEMPLATE))
    out.push("WHATSAPP_API_VERSION, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN and WHATSAPP_REMINDER_TEMPLATE are required for WHATSAPP_PROVIDER=meta_cloud.");
  if (e.INBOUND_EMAIL_PROVIDER !== "none") {
    if (!e.INBOUND_EMAIL_DOMAIN) out.push("INBOUND_EMAIL_DOMAIN is required when INBOUND_EMAIL_PROVIDER is set.");
    if (e.INBOUND_EMAIL_PROVIDER === "mailgun" ? !e.MAILGUN_WEBHOOK_SIGNING_KEY : !e.INBOUND_EMAIL_WEBHOOK_SECRET)
      out.push(e.INBOUND_EMAIL_PROVIDER === "mailgun" ? "MAILGUN_WEBHOOK_SIGNING_KEY is required for INBOUND_EMAIL_PROVIDER=mailgun." : "INBOUND_EMAIL_WEBHOOK_SECRET is required for the inbound email webhook.");
  }
  if (raw.VERCEL_ENV === "production" && (e.FEATURE_FUNDING_ENABLED || e.FEATURE_INVESTMENT_ENABLED)) out.push("Funding/investment simulations must stay disabled in production.");
  return out;
}
