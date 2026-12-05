"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { decideRecommendationAction, generateRecommendationsAction, runForecastAction } from "@/server/rag/actions";

type Res = { ok: boolean; message?: string };
function useAct() {
  const r = useRouter();
  const [busy, start] = useTransition();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = (f: () => Promise<Res>) => start(async () => { const x = await f(); setMsg({ ok: x.ok, text: x.message ?? (x.ok ? "Done." : "Failed.") }); if (x.ok) r.refresh(); });
  return { busy, msg, run };
}
const Status = ({ m }: { m: { ok: boolean; text: string } | null }) => (m ? <span role="status" className={`text-xs ${m.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}`}>{m.text}</span> : null);

export function RunForecastButton({ metric, label }: { metric: string; label: string }) {
  const a = useAct();
  const [h, setH] = useState(3);
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-sm">
      <label className="text-xs text-[var(--muted)]">Months ahead <select value={h} onChange={(e) => setH(Number(e.target.value))} className="rounded border border-[var(--line)] px-1">{[1, 2, 3, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
      <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => runForecastAction(metric, h))}>{a.busy ? "Calculating…" : label}</Button>
      <Status m={a.msg} />
    </span>
  );
}
export function GenerateRecommendationsButton({ range }: { range: { preset?: string; from?: string; to?: string } }) {
  const a = useAct();
  return <span className="inline-flex items-center gap-2"><Button type="button" disabled={a.busy} onClick={() => a.run(() => generateRecommendationsAction(range))}>{a.busy ? "Analysing…" : "Generate recommendations"}</Button><Status m={a.msg} /></span>;
}
export function DecideButtons({ id }: { id: string }) {
  const a = useAct();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => decideRecommendationAction(id, "ACKNOWLEDGED"))}>Acknowledge</Button>
      <Button type="button" variant="ghost" disabled={a.busy} onClick={() => a.run(() => decideRecommendationAction(id, "DISMISSED"))}>Dismiss</Button>
      <Status m={a.msg} />
    </span>
  );
}
