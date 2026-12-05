import { notFound, redirect } from "next/navigation";
import { getCurrentActor } from "@/server/auth/session";
import { sharedIdForCase } from "@/server/sync/sync.service";

/** Cases are shown on their shared transaction's page. */
export default async function DisputePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await getCurrentActor();
  if (!s || !/^[0-9a-f-]{36}$/.test(id)) notFound();
  const sid = await sharedIdForCase(s.actor, id, s.actor.membership?.orgId ?? null);
  if (!sid) notFound();
  redirect(`/shared/${sid}`);
}
