"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { parseMoneyToPaise } from "@/server/extraction/parse-utils";
import { checkoutCallbackAction, simulatePaymentAction, startCheckoutAction } from "@/server/payments/actions";
import type { CheckoutConfig } from "@/server/payments/providers/types";

type RazorpayCtor = new (o: Record<string, unknown>) => { open(): void; on(ev: string, cb: (r: unknown) => void): void };
declare global { interface Window { Razorpay?: RazorpayCtor } }
function loadRazorpay(): Promise<RazorpayCtor> {
  return new Promise((ok, no) => {
    if (window.Razorpay) return ok(window.Razorpay);
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js"; // hosted checkout: card/UPI/bank details never touch our servers
    s.onload = () => (window.Razorpay ? ok(window.Razorpay) : no(new Error("checkout unavailable")));
    s.onerror = () => no(new Error("checkout unavailable"));
    document.head.appendChild(s);
  });
}
const rupees = (p: number) => (p / 100).toFixed(2);

/** Pay Now for the buyer. Starts a server-side order; success is shown only after the provider's verified webhook. */
export function PayNow({ sharedId, outstandingPaise, invoiceNumber }: { sharedId: string; outstandingPaise: number; invoiceNumber: string }) {
  const r = useRouter();
  const [amount, setAmount] = useState(rupees(outstandingPaise));
  const [method, setMethod] = useState<"UPI" | "CARD" | "NETBANKING">("UPI");
  const [mock, setMock] = useState<{ paymentId: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  const pay = () => start(async () => {
    setMsg(null);
    const amountPaise = parseMoneyToPaise(amount);
    if (!amountPaise) return setMsg({ ok: false, text: "Enter an amount, e.g. 1250.00" });
    if (amountPaise > outstandingPaise) return setMsg({ ok: false, text: "That is more than the balance due." });
    const x = await startCheckoutAction({ sharedId, amountPaise, method });
    if (!x.ok) return setMsg({ ok: false, text: x.message });
    const c: CheckoutConfig = x.checkout;
    if (c.kind === "mock") { setMock({ paymentId: x.paymentId }); return setMsg({ ok: true, text: "Simulated checkout created (no money moves)." }); }
    if (c.kind !== "razorpay") return setMsg({ ok: false, text: "This payment provider is not supported in the browser yet." });
    try {
      const Rzp = await loadRazorpay();
      const rz = new Rzp({
        key: c.keyId, order_id: c.orderId, amount: c.amountPaise, currency: c.currency, name: "AccuLedger", description: `Invoice ${invoiceNumber}`,
        method: { upi: method === "UPI", card: method === "CARD", netbanking: method === "NETBANKING" },
        handler: (res: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => start(async () => {
          const v = await checkoutCallbackAction({ paymentId: x.paymentId, ...res });
          setMsg({ ok: v.ok, text: v.message }); r.refresh();
        }),
        modal: { ondismiss: () => setMsg({ ok: false, text: "Checkout closed. If money was taken, it will appear once the provider confirms." }) },
      });
      rz.on("payment.failed", () => setMsg({ ok: false, text: "The payment failed at the provider. You can try again." }));
      rz.open();
    } catch { setMsg({ ok: false, text: "Could not load the payment page. Check your connection and try again." }); }
  });
  return (
    <section aria-label="Pay now" className="space-y-2 rounded-xl border border-[var(--line)] bg-[var(--surface-0)] p-4 text-sm">
      <h2 className="font-semibold">Pay now</h2>
      <p>Balance due: <b>₹{rupees(outstandingPaise)}</b>. Payment is completed on the provider&apos;s secure page; this invoice is marked paid only when the provider confirms the payment to us.</p>
      <div className="flex flex-wrap items-end gap-2">
        <label>Amount (₹)<input className="block w-32 rounded border border-[var(--line)] px-2 py-1" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <label>Method<select className="block rounded border border-[var(--line)] px-2 py-1" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}><option value="UPI">UPI</option><option value="CARD">Credit / debit card</option><option value="NETBANKING">Netbanking</option></select></label>
        <Button disabled={busy || outstandingPaise <= 0} onClick={pay}>{busy ? "Starting…" : "Pay now"}</Button>
      </div>
      {mock && (
        <div className="rounded border border-[var(--warn-line)] bg-[var(--warn-bg)] p-2">
          <p className="font-medium text-[var(--warn-ink)]">SIMULATED checkout (development only, no money moves)</p>
          <p className="text-xs text-[var(--warn-ink)]">These buttons send a signed provider-style webhook through the real verification and processing path.</p>
          <div className="mt-1 flex gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => start(async () => { const v = await simulatePaymentAction(mock.paymentId, "captured", sharedId); setMsg({ ok: v.ok, text: v.message }); setMock(null); r.refresh(); })}>Simulate success</Button>
            <Button variant="ghost" disabled={busy} onClick={() => start(async () => { const v = await simulatePaymentAction(mock.paymentId, "failed", sharedId); setMsg({ ok: v.ok, text: v.message }); setMock(null); r.refresh(); })}>Simulate failure</Button>
          </div>
        </div>
      )}
      {msg && <p role="status" className={msg.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}>{msg.text}</p>}
    </section>
  );
}
