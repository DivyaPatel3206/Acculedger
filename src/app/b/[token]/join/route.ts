import { cookies } from "next/headers";
import { viewBillLink } from "@/server/billing/bill-link.service";

/**
 * "Try AccuLedger free" from a buyer's bill: remember the buyer's GSTIN from the bill (for 1 day, only in this browser)
 * so set-up can fill it in, then go to sign-up. Records that someone started joining from this link (no identity).
 */
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const b = await viewBillLink(token, false);
  const gstin = b?.snapshot.buyer.gstin;
  if (gstin && /^[0-9A-Z]{15}$/.test(gstin)) (await cookies()).set("al-join-gstin", gstin, { path: "/", maxAge: 86_400, sameSite: "lax", httpOnly: true, secure: new URL(req.url).protocol === "https:" });
  return new Response(null, { status: 303, headers: { location: "/register?from=bill", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
