import { ShieldCheck } from "lucide-react";
import { Logo } from "@/components/brand-mark";
import { GoldenSpiral } from "@/components/golden-spiral";

/**
 * Sign-in and sign-up (Swiss editorial redesign). On a wide screen the page is a golden split: the editorial cover
 * (61.8%) with the golden-ratio signature, and the form (38.2%). On a phone, the form comes first and the cover
 * shrinks to the logo line.
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-screen lg:grid lg:grid-cols-[minmax(0,61.8fr)_minmax(0,38.2fr)]">
      <section aria-label="AccuLedger" className="hidden flex-col justify-between border-r border-[var(--line)] p-gr-6 lg:flex">
        <div className="flex items-center justify-between border-t-2 border-[var(--ink)] pt-gr-3">
          <Logo size={34} />
          <p className="kicker">Financial ledger / India</p>
        </div>
        <div className="max-w-[34rem]">
          <GoldenSpiral size={233} animate className="mb-gr-5 text-[var(--brand)]" />
          <p className="editorial text-[2.625rem] leading-[2.875rem]">Beyond numbers. Built on trust.</p>
          <p className="mt-gr-4 max-w-[46ch] text-[1rem] leading-6 text-[var(--ink-2)]">
            Bills read once, agreed by buyer and seller, and kept in books where every change leaves a trace.
          </p>
        </div>
        <p className="micro">GST · Ledger · Verification</p>
      </section>
      <div className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-4 py-10 lg:max-w-none lg:px-gr-6">
        <p className="mb-8 lg:hidden"><Logo size={40} tagline /></p>
        <div className="border-t-2 border-[var(--ink)] bg-[var(--surface-0)] p-6 sm:p-8 lg:max-w-md">{children}</div>
        <p className="mt-5 flex items-start gap-2 text-[0.8125rem] text-[var(--ink-2)] lg:max-w-md">
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-[var(--ok)]" aria-hidden />
          Every change is logged. Bank access is read-only. Test mode: no real money moves.
        </p>
      </div>
    </main>
  );
}
