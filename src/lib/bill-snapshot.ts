import { createHash } from "node:crypto";

/**
 * What a buyer sees on a bill link (Phase 3). Taken once, when the link is made, so later edits never change what was
 * sent. Only what is printed on a tax invoice: no PAN, no bank account, no internal ids, no notes, no payment links.
 * Money is in paise as strings (JSON has no bigint).
 */
export type BillSnapshot = {
  v: 1;
  number: string; issueDate: string; dueDate: string | null; placeOfSupply: string | null;
  seller: { name: string; gstin: string | null; state: string | null };
  buyer: { name: string | null; gstin: string | null };
  items: { description: string; hsn: string | null; quantity: string; unit: string | null; ratePaise: string; taxRateBp: number; taxablePaise: string; taxPaise: string; totalPaise: string }[];
  totals: { taxablePaise: string; cgstPaise: string; sgstPaise: string; igstPaise: string; otherPaise: string; totalPaise: string };
};
type Inv = {
  number: string; issueDate: Date; dueDate: Date | null; placeOfSupplyState: string | null; sellerName: string | null; sellerGstin: string; buyerName: string | null; buyerGstin: string | null;
  subtotalPaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint; otherChargesPaise: bigint; totalPaise: bigint;
  items: { description: string; hsnCode: string | null; quantity: { toString(): string }; unit: string | null; unitPricePaise: bigint; taxRateBp: number; taxablePaise: bigint; taxPaise: bigint; totalPaise: bigint }[];
};
const d = (x: Date | null) => (x ? x.toISOString().slice(0, 10) : null);

export function billSnapshot(i: Inv, seller: { legalName: string | null; tradeName: string | null; stateCode: string | null }): BillSnapshot {
  return {
    v: 1, number: i.number, issueDate: d(i.issueDate)!, dueDate: d(i.dueDate), placeOfSupply: i.placeOfSupplyState,
    seller: { name: seller.tradeName || seller.legalName || i.sellerName || "Seller", gstin: i.sellerGstin || null, state: seller.stateCode },
    buyer: { name: i.buyerName, gstin: i.buyerGstin },
    items: i.items.map((x) => ({ description: x.description.slice(0, 300), hsn: x.hsnCode, quantity: x.quantity.toString(), unit: x.unit, ratePaise: x.unitPricePaise.toString(), taxRateBp: x.taxRateBp, taxablePaise: x.taxablePaise.toString(), taxPaise: x.taxPaise.toString(), totalPaise: x.totalPaise.toString() })),
    totals: { taxablePaise: (i.subtotalPaise - i.otherChargesPaise).toString(), cgstPaise: i.cgstPaise.toString(), sgstPaise: i.sgstPaise.toString(), igstPaise: i.igstPaise.toString(), otherPaise: i.otherChargesPaise.toString(), totalPaise: i.totalPaise.toString() },
  };
}

/** Stable JSON (sorted keys) so the same bill always hashes the same. */
export function canonical(x: unknown): string {
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  return `{${Object.keys(x as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((x as Record<string, unknown>)[k])}`).join(",")}}`;
}
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** Token in the URL: 32 random bytes, base64url (43 characters). Only its SHA-256 is stored. */
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
