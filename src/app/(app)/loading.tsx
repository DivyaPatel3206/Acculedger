import { PageSkeleton } from "@/components/skeleton";

/** Shown instantly on navigation while the next page loads its data. */
export default function Loading() {
  return <PageSkeleton />;
}
