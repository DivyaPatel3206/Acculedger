export function Field({
  label,
  name,
  type = "text",
  errors,
  hint,
  autoComplete,
  children,
}: {
  label: string;
  name: string;
  type?: string;
  errors?: string[];
  hint?: string;
  autoComplete?: string;
  children?: React.ReactNode;
}) {
  const id = `f-${name}`;
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children ?? (
        <input
          id={id}
          name={name}
          type={type}
          autoComplete={autoComplete}
          aria-invalid={!!errors?.length}
          aria-describedby={`${id}-msg`}
          className="w-full rounded-md border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        />
      )}
      <p
        id={`${id}-msg`}
        className={errors?.length ? "text-sm text-[var(--danger-ink)]" : "text-xs text-[var(--muted)]"}
      >
        {errors?.[0] ?? hint}
      </p>
    </div>
  );
}
export const selectCls =
  "w-full rounded-md border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-[var(--accent)]";
