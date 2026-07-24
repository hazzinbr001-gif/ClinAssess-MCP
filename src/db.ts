import pg from "pg";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set. Point this at the ClinAssess Supabase Postgres instance.");
}

// Supabase Postgres requires SSL; reject unauthorized is disabled because
// Supabase's pooler cert chain isn't always in the default CA bundle on Fly.
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30_000,
  statement_timeout: 8_000,
});

const READ_ONLY_ROLE_STATEMENT = "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY";

/**
 * Runs a query inside a READ ONLY transaction. Any write attempt inside `sql`
 * will be rejected by Postgres itself, regardless of what the caller wrote.
 * This is the real safety boundary -- not just the SELECT-only text check
 * upstream of this function.
 */
export async function runReadOnlyQuery<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(READ_ONLY_ROLE_STATEMENT);
    const result = await client.query(sql, params);
    await client.query("COMMIT");
    return result.rows as T[];
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
