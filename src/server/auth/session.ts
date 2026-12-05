import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { auth } from "./auth";
import { resolveActor } from "./actor";

/**
 * Both lookups are memoised per request with React cache(): the layout, the page and every section on it share one
 * session check and one membership lookup instead of repeating them (each repeat is several database round trips).
 * Membership and role are still read from the database on every request, so permission changes apply at once.
 */
export const getSessionUser = cache(async () => {
  const s = await auth.api.getSession({ headers: await headers() });
  return s?.user ?? null;
});
/** Current user + authorization actor, or null when signed out. */
export const getCurrentActor = cache(async () => {
  const user = await getSessionUser();
  if (!user) return null;
  const actor = await resolveActor(user.id);
  return actor ? { user, actor } : null;
});
