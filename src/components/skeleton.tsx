import { GoldenSpiral } from "./golden-spiral";

/** Loading placeholders. Pulse is disabled under prefers-reduced-motion (globals.css). */
export function Bar({ className = "" }: { className?: string }) {
  return <span aria-hidden className={`block animate-pulse rounded-lg bg-[var(--surface)] ${className}`} />;
}
export function PanelSkeleton({ rows = 3, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`panel space-y-3 p-5 ${className}`} aria-hidden>
      <Bar className="h-4 w-40" />
      {Array.from({ length: rows }, (_, i) => <Bar key={i} className={`h-3 ${i % 2 ? "w-2/3" : "w-full"}`} />)}
    </div>
  );
}
export function PageSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <div className="space-y-6" role="status" aria-live="polite">
      <span className="sr-only">{label}…</span>
      <div className="flex items-end justify-between gap-4 border-b border-[var(--line)] pb-gr-4">
        <div className="space-y-2"><Bar className="h-3 w-28" /><Bar className="h-7 w-56" /><Bar className="h-3 w-96 max-w-full" /></div>
        <GoldenSpiral size={55} animate className="shrink-0 text-[var(--line-strong)]" />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <PanelSkeleton rows={2} /><PanelSkeleton rows={2} /><PanelSkeleton rows={2} />
      </div>
      <PanelSkeleton rows={6} />
    </div>
  );
}
