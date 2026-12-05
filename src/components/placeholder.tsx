import { NAV } from "@/config/nav";
import { isEnabled } from "@/lib/flags";
import { Badge } from "@/components/ui/badge";

export function Placeholder({ slug }: { slug: string }) {
  const item = NAV.find((n) => n.slug === slug);
  if (!item) return null;
  const disabled = item.flag ? !isEnabled(item.flag) : false;
  return (
    <section className="max-w-2xl">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">{item.label}</h1>
        <Badge>Not built yet</Badge>
        {item.flag && (
          <Badge tone="off">{disabled ? "Disabled by feature flag" : "Flag on (simulated)"}</Badge>
        )}
      </div>
      <p className="text-[var(--muted)]">{item.summary}</p>
      {item.flag && (
        <p className="mt-4 rounded-md border border-[var(--line)] bg-[var(--card)] p-3 text-sm">
          This is a simulation. No real funds are held, moved or promised, and nothing here is
          financial advice. It stays off until legal and compliance review is complete.
        </p>
      )}
      <h2 className="mt-6 text-sm font-semibold">Planned for this page</h2>
      <ul className="mt-2 list-disc pl-5 text-sm text-[var(--muted)]">
        {item.planned.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </section>
  );
}
