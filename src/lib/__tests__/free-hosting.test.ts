import { describe, expect, it } from "vitest";
import { hourIn, parseHours, withinHours } from "@/lib/job-window";
import { isDeviceEngine, parseDevicePages } from "@/lib/ocr/device-pages";
import { textFromItems, usableLayer } from "@/lib/pdf-text";
import { appKey, authKey, clientIp } from "@/server/security/rate-limit-key";

describe("job window", () => {
  it("parses hour ranges", () => {
    expect(parseHours("9-21")).toEqual({ from: 9, to: 21 });
    expect(parseHours(" 22 - 6 ")).toEqual({ from: 22, to: 6 });
    expect(parseHours("")).toBeNull();
    expect(parseHours("5-5")).toBeNull();
    expect(parseHours("25-3")).toBeNull();
    expect(parseHours(undefined)).toBeNull();
  });
  it("uses the app time zone", () => {
    const t = new Date("2026-12-05T03:00:00Z"); // 08:30 IST
    expect(hourIn(t, "Asia/Kolkata")).toBe(8);
    expect(withinHours(t, "Asia/Kolkata", parseHours("9-21"))).toBe(false);
    expect(withinHours(new Date("2026-12-05T03:30:00Z"), "Asia/Kolkata", parseHours("9-21"))).toBe(true); // 09:00
    expect(withinHours(new Date("2026-12-05T15:30:00Z"), "Asia/Kolkata", parseHours("9-21"))).toBe(false); // 21:00
  });
  it("wraps past midnight and allows everything when unset", () => {
    expect(withinHours(new Date("2026-12-05T18:30:00Z"), "Asia/Kolkata", parseHours("22-6"))).toBe(true); // 00:00
    expect(withinHours(new Date("2026-12-05T06:30:00Z"), "Asia/Kolkata", parseHours("22-6"))).toBe(false); // 12:00
    expect(withinHours(new Date(), "Asia/Kolkata", null)).toBe(true);
  });
});

describe("device pages", () => {
  const page = { pageNo: 1, engine: "device:tesseract.js@7/eng", text: "TAX INVOICE\r\nNo 42\u0007", confidence: 0.82, width: 1200, height: 1600 };
  it("accepts valid pages, cleans text and sorts by page", () => {
    const r = parseDevicePages(JSON.stringify([{ ...page, pageNo: 2 }, page]));
    expect(r?.map((p) => p.pageNo)).toEqual([1, 2]);
    expect(r?.[0].text).toBe("TAX INVOICE\nNo 42");
  });
  it("rejects anything malformed (the server then reads the bill)", () => {
    expect(parseDevicePages(null)).toBeNull();
    expect(parseDevicePages("not json")).toBeNull();
    expect(parseDevicePages("[]")).toBeNull();
    expect(parseDevicePages(JSON.stringify([{ ...page, engine: "server" }]))).toBeNull();
    expect(parseDevicePages(JSON.stringify([page, page]))).toBeNull();
    expect(parseDevicePages(JSON.stringify([{ ...page, confidence: 7 }]))).toBeNull();
    expect(parseDevicePages(JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ ...page, pageNo: i + 1 }))))).toBeNull();
    expect(parseDevicePages(JSON.stringify([{ ...page, text: "x".repeat(60_001) }]))).toBeNull();
  });
  it("tells device engines apart", () => {
    expect(isDeviceEngine("device:pdf-text-layer")).toBe(true);
    expect(isDeviceEngine("tesseract.js@7/eng-best-int")).toBe(false);
    expect(isDeviceEngine(null)).toBe(false);
  });
});

describe("pdf text grouping (shared by server and device)", () => {
  it("orders lines top to bottom and words left to right", () => {
    const items = [{ str: "World", transform: [1, 0, 0, 1, 50, 700] }, { str: "Hello", transform: [1, 0, 0, 1, 10, 700] }, { str: "Next", transform: [1, 0, 0, 1, 10, 680] }, { str: "  ", transform: [1, 0, 0, 1, 0, 0] }, {}];
    expect(textFromItems(items)).toBe("Hello  World\nNext");
    expect(usableLayer("short")).toBeNull();
    expect(usableLayer("x".repeat(40))).toBe("x".repeat(40));
  });
});

describe("rate-limit keys", () => {
  it("hashes the caller and matches the database's key format", () => {
    const k = appKey("bill-answer", "203.0.113.9");
    expect(k).toMatch(/^app:bill-answer:[0-9a-f]{64}$/);
    expect(k).not.toContain("203.0.113.9");
    expect(appKey("bill-answer", "203.0.113.9")).toBe(k);
    expect(appKey("gstin-lookup", "203.0.113.9")).not.toBe(k.replace("bill-answer", "gstin-lookup"));
    expect(authKey("203.0.113.9/sign-in/email")).toMatch(/^auth:[0-9a-f]{64}$/);
    expect(() => appKey("Bad Scope", "x")).toThrow();
  });
  it("takes the first forwarded address", () => {
    expect(clientIp("198.51.100.1, 10.0.0.1")).toBe("198.51.100.1");
    expect(clientIp(null)).toBe("unknown");
    expect(clientIp("x".repeat(80))).toBe("unknown");
  });
});
