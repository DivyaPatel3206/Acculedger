import { PageSkeleton } from "@/components/skeleton";

/** Instant fallback while the onboarding page checks the session. */
export default function Loading() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <PageSkeleton label="Loading onboarding" />
    </main>
  );
}
