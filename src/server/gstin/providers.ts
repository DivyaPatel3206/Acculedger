import "server-only";
import { createHash } from "node:crypto";
import { getEnv } from "@/lib/env";
import { localCheck, type ProviderStatus } from "./policy";

/**
 * GSTIN verification provider boundary. Official verification comes from the GST system through a licensed GSP or a
 * third-party API; this code never scrapes the government portal. No real provider ships here.
 *  - mock: development/test only, deterministic, ALWAYS stored with isMock = true and shown as "MOCK result".
 *  - http: a template for a third-party API returning { status, legalName, tradeName, reference }; map your
 *          provider's actual contract in mapHttpResponse() before use. Not exercised against any provider.
 */
export type GstinResult = { status: ProviderStatus; legalName: string | null; tradeName: string | null; reference: string | null; stateCode: string | null };
export class GstinProviderError extends Error { constructor(public code: "TIMEOUT" | "HTTP" | "BAD_RESPONSE" | "NOT_CONFIGURED", m: string) { super(m); this.name = "GstinProviderError"; } }
export interface GstinProvider { readonly id: string; readonly isMock: boolean; verify(gstin: string): Promise<GstinResult> }

export function mockGstinProvider(production: boolean, names: Record<string, string> = {}): GstinProvider {
  if (production) throw new GstinProviderError("NOT_CONFIGURED", "The mock GSTIN provider is disabled in production");
  return {
    id: "mock", isMock: true,
    async verify(gstin) {
      const l = localCheck(gstin);
      const ref = "MOCK-" + createHash("sha256").update(l.normalized).digest("hex").slice(0, 10);
      if (!l.checksumValid) return { status: "NOT_FOUND", legalName: null, tradeName: null, reference: ref, stateCode: l.stateCode };
      return { status: "ACTIVE", legalName: names[l.normalized] ?? null, tradeName: null, reference: ref, stateCode: l.stateCode };
    },
  };
}

const STATUS: Record<string, ProviderStatus> = { active: "ACTIVE", act: "ACTIVE", cancelled: "CANCELLED", cnl: "CANCELLED", suspended: "SUSPENDED", sus: "SUSPENDED", inactive: "INACTIVE", not_found: "NOT_FOUND" };
export function mapHttpResponse(j: unknown, gstin: string): GstinResult {
  const o = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
  const s = typeof o.status === "string" ? STATUS[o.status.toLowerCase()] : undefined;
  if (!s) throw new GstinProviderError("BAD_RESPONSE", "unrecognised provider status");
  return { status: s, legalName: typeof o.legalName === "string" ? o.legalName : null, tradeName: typeof o.tradeName === "string" ? o.tradeName : null, reference: typeof o.reference === "string" ? o.reference : null, stateCode: gstin.slice(0, 2) };
}
export function httpGstinProvider(cfg: { name: string; url: string; apiKey: string; timeoutMs: number }): GstinProvider {
  return {
    id: cfg.name, isMock: false,
    async verify(gstin) {
      let res: Response;
      try {
        res = await fetch(`${cfg.url}?gstin=${encodeURIComponent(gstin)}`, { headers: { authorization: `Bearer ${cfg.apiKey}`, accept: "application/json" }, signal: AbortSignal.timeout(cfg.timeoutMs) });
      } catch (e) { throw new GstinProviderError((e as Error).name === "TimeoutError" ? "TIMEOUT" : "HTTP", "provider request failed"); }
      if (res.status === 404) return { status: "NOT_FOUND", legalName: null, tradeName: null, reference: null, stateCode: gstin.slice(0, 2) };
      if (!res.ok) throw new GstinProviderError("HTTP", `provider returned ${res.status}`);
      return mapHttpResponse(await res.json().catch(() => null), gstin);
    },
  };
}
/** null = no verification provider: only the local format/checksum check is recorded. */
export function getGstinProvider(): GstinProvider | null {
  const e = getEnv();
  if (e.GSTIN_PROVIDER === "mock") return mockGstinProvider(e.NODE_ENV === "production");
  if (e.GSTIN_PROVIDER === "http") {
    if (!e.GSTIN_PROVIDER_URL || !e.GSTIN_PROVIDER_API_KEY || !e.GSTIN_PROVIDER_NAME) throw new GstinProviderError("NOT_CONFIGURED", "GSTIN_PROVIDER=http needs GSTIN_PROVIDER_NAME, _URL and _API_KEY");
    if (["mock", "local-format", "none"].includes(e.GSTIN_PROVIDER_NAME)) throw new GstinProviderError("NOT_CONFIGURED", "reserved provider name");
    return httpGstinProvider({ name: e.GSTIN_PROVIDER_NAME, url: e.GSTIN_PROVIDER_URL, apiKey: e.GSTIN_PROVIDER_API_KEY, timeoutMs: e.PROVIDER_TIMEOUT_MS });
  }
  return null;
}
