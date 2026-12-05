import { PageSkeleton } from "@/components/skeleton";

/** Instant fallback for navigations into this page (Next.js instant navigation: one boundary per segment). */
export default function Loading() {
  return <PageSkeleton label="Loading audit intelligence" />;
}
