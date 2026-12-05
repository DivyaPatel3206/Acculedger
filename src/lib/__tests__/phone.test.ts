import { describe, expect, it } from "vitest";
import { indianMobile, isPhoneEmail, phoneEmail } from "../phone";

describe("phone sign-in helpers", () => {
  it("normalises Indian mobiles and rejects the rest", () => {
    for (const x of ["98765 43210", "+91-98765-43210", "098765 43210", "919876543210"]) expect(indianMobile(x)).toBe("+919876543210");
    for (const x of ["12345 67890", "9876543", "+1 415 555 0100", "", null]) expect(indianMobile(x as string)).toBe(null);
  });
  it("phone-only accounts get an address nothing is ever sent to", () => {
    expect(phoneEmail("+919876543210")).toBe("919876543210@phone.acculedger.invalid");
    expect(isPhoneEmail(phoneEmail("+919876543210"))).toBe(true);
    expect(isPhoneEmail("a@b.in")).toBe(false);
  });
});
