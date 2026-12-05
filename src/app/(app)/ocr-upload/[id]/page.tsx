import { notFound } from "next/navigation";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { getReview } from "@/server/services/invoice-review.service";
import { ReviewScreen } from "@/components/forms/review-screen";
import type { Issue } from "@/server/extraction/types";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ next?: string }> }) {
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const s = await getCurrentActor();
  const m = s?.actor.membership;
  if (!s || !m || !/^[0-9a-f-]{36}$/.test(id)) notFound();
  const r = await getReview(s.actor, m.orgId, id);
  if (!r) notFound();
  // Per-field OCR confidence map for highlighting.
  const conf: Record<string, number> = {};
  const c = r.candidates;
  for (const [k, v] of Object.entries(c)) if (k !== "items") conf[k] = (v as { confidence: number }).confidence;
  c.items.forEach((it, i) => Object.entries(it).forEach(([k, v]) => (conf[`items.${i}.${k}`] = (v as { confidence: number }).confidence)));
  return (
    <ReviewScreen
      resultId={r.resultId} version={r.version} state={r.state} orgType={m.orgType}
      canWrite={can(s.actor, "documents:write", { orgId: m.orgId })}
      fileUrl={r.fileUrl} mimeType={r.document.mimeType} fileName={r.document.fileName}
      pages={r.pages} original={r.original} reviewed={r.reviewed} issues={r.issues as Issue[]} conf={conf}
      engine={r.engine} extractor={r.extractor}
      next={sp.next === "onboarding" && can(s.actor, "payments:read", { orgId: m.orgId }) ? { href: "/onboarding?step=bank", label: "Next: see what your bank already shows" } : sp.next === "onboarding" ? { href: "/?welcome=1", label: "Go to Home" } : undefined}
    />
  );
}
