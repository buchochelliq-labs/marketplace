import "server-only";
import pg from "pg";

// The server's database access. Queries run in a transaction under the role
// and JWT claims of whoever is asking, exactly as Supabase's REST API does it,
// so the row-level security in supabase/migrations applies unchanged:
//   asAnon     – a visitor
//   asUser     – a signed-in user (auth.uid() = their id)
//   asService  – the app itself (webhooks, indexer, downloads); bypasses RLS
// DATABASE_URL is Supabase's pooled connection string (Settings → Database).

declare global {
  var __hubPool: pg.Pool | undefined;
}

function pool(): pg.Pool {
  if (!globalThis.__hubPool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    globalThis.__hubPool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 30_000 });
    // An idle connection the server (or Supabase's pooler) drops must not take the process down.
    globalThis.__hubPool.on("error", (e) => console.warn(`database connection dropped: ${e.message}`));
  }
  return globalThis.__hubPool;
}

export type Db = pg.PoolClient;

async function run<T>(role: "anon" | "authenticated" | "service_role", sub: string | null, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    await client.query("begin");
    const claims = JSON.stringify(sub ? { sub, role } : { role });
    await client.query(
      `select set_config('role', $1, true), set_config('request.jwt.claim.sub', $2, true),
              set_config('request.jwt.claim.role', $1, true), set_config('request.jwt.claims', $3, true)`,
      [role, sub ?? "", claims],
    );
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export const asAnon = <T>(fn: (db: Db) => Promise<T>) => run("anon", null, fn);
export const asUser = <T>(userId: string, fn: (db: Db) => Promise<T>) => run("authenticated", userId, fn);
export const asService = <T>(fn: (db: Db) => Promise<T>) => run("service_role", null, fn);
/** As the user if signed in, else as a visitor. */
export const asViewer = <T>(userId: string | null | undefined, fn: (db: Db) => Promise<T>) =>
  userId ? asUser(userId, fn) : asAnon(fn);

/** A raw connection outside any role (the indexer manages its own transaction). */
export async function withConnection<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

/** A Postgres error raised by our functions, with the message meant for people. */
export function dbMessage(e: unknown): string {
  const m = (e as { message?: string })?.message ?? String(e);
  return m.replace(/^error:\s*/i, "");
}
