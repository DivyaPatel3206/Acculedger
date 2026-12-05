import { cn } from "@/lib/utils";

/**
 * The golden-ratio signature (docs/ui-theme.md): a 89 × 55 golden rectangle divided into Fibonacci squares
 * (55, 34, 21, 13, 8, 5, 3, 2, 1) with the quarter-circle spiral drawn through them. Used sparingly: the sign-in page,
 * loading and empty states, report covers. Never behind financial data. Takes the text colour (currentColor).
 */
const SQUARES = "M0 0h55v55h-55Z M55 0h34v34h-34Z M68 34h21v21h-21Z M55 42h13v13h-13Z M55 34h8v8h-8Z M63 34h5v5h-5Z M65 39h3v3h-3Z M63 40h2v2h-2Z M63 39h1v1h-1Z";
const SPIRAL = "M0 55 A55 55 0 0 1 55 0 A34 34 0 0 1 89 34 A21 21 0 0 1 68 55 A13 13 0 0 1 55 42 A8 8 0 0 1 63 34 A5 5 0 0 1 68 39 A3 3 0 0 1 65 42 A2 2 0 0 1 63 40 A1 1 0 0 1 64 39";

export function GoldenSpiral({ size = 89, className, animate = false, grid = true }: { size?: number; className?: string; animate?: boolean; grid?: boolean }) {
  return (
    <svg viewBox="-1 -1 91 57" width={size} height={(size * 57) / 91} className={cn(animate && "al-spiral", className)} aria-hidden focusable="false">
      {grid && <path d={SQUARES} fill="none" stroke="currentColor" strokeOpacity={0.45} strokeWidth={0.5} vectorEffect="non-scaling-stroke" />}
      <path d={SPIRAL} fill="none" stroke="currentColor" strokeWidth={1.25} vectorEffect="non-scaling-stroke" strokeLinecap="square" />
    </svg>
  );
}
