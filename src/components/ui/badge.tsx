import { cn } from "@/lib/utils";
import { StatusPill } from "./status";
/** Kept for existing pages; new code uses StatusPill (icon + word, never colour alone). */
export function Badge({ tone = "neutral", className, ...p }: React.HTMLAttributes<HTMLSpanElement> & { tone?: "neutral" | "demo" | "off" }) {
  if (tone === "demo") return <StatusPill tone="warn" className={className} {...p} />;
  return <span className={cn("pill", tone === "off" && "text-[var(--muted)]", className)} {...p} />;
}
