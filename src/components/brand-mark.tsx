import { BRAND_PATH, BRAND_VIEWBOX } from "./brand-path";

/** The AccuLedger A/L monogram. Takes the text colour (currentColor), so it works on light, dark and teal. */
export function BrandMark({ size = 28, className, title }: { size?: number; className?: string; title?: string }) {
  return (
    <svg viewBox={BRAND_VIEWBOX} height={size} width={(size * 1051) / 814} className={className} role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <path fill="currentColor" fillRule="evenodd" d={BRAND_PATH} />
    </svg>
  );
}

/** App-icon style: white mark on the deep-teal tile, as in the final logo. */
export function BrandTile({ size = 34 }: { size?: number }) {
  return (
    <span className="inline-grid place-items-center rounded-[22%] bg-[var(--deep)] text-[var(--on-deep)]" style={{ width: size, height: size }} aria-hidden>
      <BrandMark size={Math.round(size * 0.5)} />
    </span>
  );
}

/** Logo lockup: tile + wordmark. */
export function Logo({ size = 34, tagline = false }: { size?: number; tagline?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5" aria-label="AccuLedger">
      <BrandTile size={size} />
      <span className="leading-tight">
        <span className="block text-[15px] font-semibold tracking-tight">AccuLedger</span>
        {tagline && <span className="block text-[11px] uppercase tracking-[0.08em] text-[var(--muted)]">Beyond numbers. Built on trust.</span>}
      </span>
    </span>
  );
}
