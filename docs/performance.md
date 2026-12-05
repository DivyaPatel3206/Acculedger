# Performance notes

## What the app does to stay fast

- **One sign-in check per request.** `getSessionUser` / `getCurrentActor` are memoised with React `cache()`, so the
  layout, the page and every section share one session check and one membership lookup.
- **Session cookie cache (Better Auth `cookieCache`, 5 minutes).** The session is verified from a signed cookie
  instead of a database query on every request. Trade-off: a session revoked from another device stays valid for up
  to 5 minutes. Membership, role and auditor engagement are still read from the database on every request, so
  removing someone from a business takes effect immediately.
- **Warm database connections.** The pool keeps idle connections for 4 minutes (pg's default is 10 s), so a short
  pause does not cost a new TLS handshake to a remote database. Pool size: `DB_POOL_MAX` (default 10).
- **Instant feedback.** Every page folder has its own `loading.tsx` (Next.js instant navigations need a boundary in the destination segment, not only an ancestor), so a skeleton shows as soon as a link is clicked; the dashboard
  streams its sections (hero, journals, attention panel, details) independently behind their own skeletons.
- **Late-payment model** uses a binary search over decided outcomes: about 240 ms on one core for 5,000 invoices,
  a few milliseconds for typical data.

## What you control

| Cause | Fix |
|---|---|
| `pnpm dev` compiles each page the first time you open it (several seconds) and skips optimisations | Judge speed with `pnpm build` then `pnpm start` |
| Database far away (every query is a round trip) | Put Neon in the region nearest your users (Mumbai if your account offers it) and deploy the app in the same region |
| Neon free tier suspends the database after ~5 idle minutes; the first request then waits for it to wake | Expected on the free tier; paid plans can disable auto-suspend |
| Many open browser tabs on the dev server | Close unused tabs; each one keeps re-rendering on file changes |
