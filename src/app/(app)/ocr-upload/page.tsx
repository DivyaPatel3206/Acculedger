import Link from "next/link";
import { FileText, ScanLine } from "lucide-react";
import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { listDocuments } from "@/server/services/ocr-pipeline.service";
import { AutoRefresh, UploadForm } from "@/components/forms/upload-form";
import { RetryButton } from "@/components/forms/review-screen";
import { StatusPill, type Tone } from "@/components/ui/status";
import { Card, CardHeader } from "@/components/ui/card";
import { AllClear, EmptyState } from "@/components/states";
import { shortDate } from "@/lib/format";

type Doc = Awaited<ReturnType<typeof listDocuments>>[number];
const STEP: Record<string, string> = { UPLOAD: "Uploaded", FILE_PROCESSING: "Preparing the file", OCR: "Reading the text", TEXT_EXTRACTION: "Reading the text", FIELD_EXTRACTION: "Finding the details", VALIDATION: "Checking the sums", HUMAN_REVIEW: "Ready to check", CONFIRMED: "Confirmed" };

function stateOf(d: Doc): { tone: Tone; label: string; group: "check" | "working" | "failed" | "done" } {
  const j = d.job;
  if (!j) return { tone: "neutral", label: "Waiting", group: "working" };
  if (j.resultState === "CONFIRMED") return { tone: "ok", label: "Confirmed", group: "done" };
  if (j.resultState === "REJECTED") return { tone: "neutral", label: "Rejected", group: "done" };
  if (j.resultId) return { tone: "warn", label: "Ready to check", group: "check" };
  if (["FAILED", "TIMED_OUT", "UNREADABLE"].includes(j.status)) return { tone: "danger", label: j.status === "UNREADABLE" ? "Could not read" : "Did not finish", group: "failed" };
  return { tone: "pending", label: STEP[j.stage] ?? "Reading", group: "working" };
}

/**
 * Bills (design spec): where you stand (how many wait for you), what needs you (bills to check, uploads that failed),
 * then everything uploaded. One big "Snap or drop a bill" area at the top.
 */
export default async function BillsPage() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !can(s.actor, "documents:read", { orgId })) return <p className="text-[var(--ink-2)]">Your role does not include bills.</p>;
  const docs = await listDocuments(s.actor, orgId);
  const writable = can(s.actor, "documents:write", { orgId });
  const rows = docs.map((d) => ({ d, st: stateOf(d) }));
  const toCheck = rows.filter((r) => r.st.group === "check"), failed = rows.filter((r) => r.st.group === "failed");
  const busy = rows.some((r) => r.st.group === "working");
  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-[1.625rem] font-semibold leading-8 tracking-[-0.015em]">Bills</h1>
        <p className="mt-1 text-[var(--ink-2)]">
          {toCheck.length ? `${toCheck.length} bill${toCheck.length === 1 ? " is" : "s are"} waiting for you to check.` : "No bills are waiting for you."}
          {busy ? " Some uploads are still being read." : ""}
        </p>
      </header>

      {writable && <UploadForm />}
      <AutoRefresh active={busy} />

      <section aria-labelledby="check-h">
        <h2 id="check-h" className="mb-3 text-[1.125rem] font-semibold leading-[1.625rem]">To check</h2>
        {toCheck.length + failed.length === 0 ? (
          <AllClear title="Nothing to check" line={docs.length ? "Every uploaded bill has been checked." : undefined} />
        ) : (
          <ul className="space-y-2">
            {[...toCheck, ...failed].map(({ d, st }) => <DocRow key={d.id} d={d} st={st} writable={writable} />)}
          </ul>
        )}
      </section>

      <Card>
        <CardHeader title="All uploads" sub="Newest first. Each bill keeps its original file." />
        {docs.length === 0 ? (
          <EmptyState icon={ScanLine} title="Bills you upload appear here" line="Try one: take a photo of any bill on your desk. It is read in a few seconds and waits for you to check it." />
        ) : (
          <ul className="divide-y divide-[var(--line)]">
            {rows.map(({ d, st }) => (
              <li key={d.id} className="flex min-h-14 flex-wrap items-center justify-between gap-2 py-2">
                <span className="flex min-w-0 items-center gap-3">
                  <FileText size={18} strokeWidth={1.75} className="shrink-0 text-[var(--muted)]" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{d.fileName}</span>
                    <span className="block text-[0.8125rem] text-[var(--muted)]">{shortDate(d.createdAt)}</span>
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <StatusPill tone={st.tone}>{st.label}</StatusPill>
                  {d.job?.resultId && <Link className="text-[0.875rem] font-medium text-[var(--brand)]" href={`/ocr-upload/${d.job.resultId}`}>{st.group === "check" ? "Check" : "View"}</Link>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function DocRow({ d, st, writable }: { d: Doc; st: ReturnType<typeof stateOf>; writable: boolean }) {
  const j = d.job;
  return (
    <li className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border border-l-4 border-[var(--line)] bg-[var(--surface-0)] p-4 ${st.group === "failed" ? "border-l-[var(--danger)]" : "border-l-[var(--warn)]"}`}>
      <span className="min-w-0">
        <span className="block truncate font-semibold">{d.fileName}</span>
        <span className="block text-[0.8125rem] text-[var(--ink-2)]">
          {st.group === "failed" ? `${j?.error ?? "The file could not be read."} Try again, or upload a clearer photo.` : `Uploaded ${shortDate(d.createdAt)}. Check the details and confirm.`}
        </span>
      </span>
      {j?.resultId ? (
        <Link href={`/ocr-upload/${j.resultId}`} className="inline-flex min-h-10 items-center rounded-lg bg-[var(--brand)] px-4 text-[0.875rem] font-medium text-[var(--on-brand)] hover:bg-[var(--brand-hover)]">Check this bill</Link>
      ) : j && writable ? <RetryButton jobId={j.id} /> : null}
    </li>
  );
}
