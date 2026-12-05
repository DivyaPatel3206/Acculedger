import { describe, expect, it } from "vitest";
import { metaCloudWhatsapp, metaTemplateBody, toE164India } from "../whatsapp";

describe("WhatsApp adapter", () => {
  it("normalises Indian mobile numbers and rejects others", () => {
    expect(toE164India("98765 43210")).toBe("919876543210");
    expect(toE164India("+91-98765-43210")).toBe("919876543210");
    expect(toE164India("098765 43210")).toBe("919876543210");
    expect(toE164India("0261 2345678")).toBeNull(); // landline
    expect(toE164India("12345")).toBeNull();
  });
  it("builds a template message body", () => {
    expect(metaTemplateBody({ to: "919876543210", template: "payment_reminder", language: "en", params: ["SL/1", "₹1,000"] })).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "919876543210", type: "template",
      template: { name: "payment_reminder", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "SL/1" }, { type: "text", text: "₹1,000" }] }] },
    });
  });
  it("calls the Cloud API with the token and maps errors without provider text (stubbed fetch, no network)", async () => {
    const calls: { url: string; auth: string }[] = [];
    const ok = metaCloudWhatsapp({ apiVersion: "vTEST", phoneNumberId: "123", accessToken: "tok", timeoutMs: 1000, fetchImpl: (async (url: string, init: RequestInit) => { calls.push({ url, auth: (init.headers as Record<string, string>).authorization }); return new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), { status: 200 }); }) as unknown as typeof fetch });
    expect(await ok.send({ to: "919876543210", template: "t", language: "en", params: [] })).toEqual({ ok: true, messageId: "wamid.X" });
    expect(calls).toEqual([{ url: "https://graph.facebook.com/vTEST/123/messages", auth: "Bearer tok" }]);
    const bad = metaCloudWhatsapp({ apiVersion: "v", phoneNumberId: "1", accessToken: "t", timeoutMs: 1000, fetchImpl: (async () => new Response(JSON.stringify({ error: { code: 131026, message: "Receiver 919876543210 incapable" } }), { status: 400 })) as unknown as typeof fetch });
    expect(await bad.send({ to: "919876543210", template: "t", language: "en", params: [] })).toEqual({ ok: false, error: "HTTP_400_131026" });
  });
});
