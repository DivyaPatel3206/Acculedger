import "server-only";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { getEnv } from "@/lib/env";

export type Db = PrismaClient;
/** Builds a client for the RLS-subject runtime role. Never pass an owner/superuser URL here. */
export const createDb = (url: string): Db =>
  new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      // Keep warm connections: opening a new TLS connection to a remote database costs several round trips, and pg's
      // default 10 s idle timeout meant the first click after a short pause paid that again.
      max: Number(process.env.DB_POOL_MAX ?? 10),
      idleTimeoutMillis: 4 * 60_000,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
    }),
  });

const g = globalThis as unknown as { __db?: Db };
export const db: Db = (g.__db ??= createDb(getEnv().APP_DATABASE_URL));
