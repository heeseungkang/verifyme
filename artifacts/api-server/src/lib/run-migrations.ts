/**
 * Lightweight SQL migration runner.
 *
 * Scans lib/db/migrations/*.sql in filename order and applies any that have
 * not yet been recorded in the _migrations tracking table. Each migration is
 * applied in a transaction so a partial failure leaves the DB unchanged.
 *
 * This runs at server startup (before listen) so the schema is always
 * up-to-date when the application begins serving requests.
 */
import path from "path";
import fs from "fs/promises";
import { pool } from "@workspace/db";
import { logger } from "./logger";

// The dev/start script runs from artifacts/api-server, so the monorepo root
// is two directories up.  An explicit env override is supported for unusual
// deployment layouts.
const MIGRATIONS_DIR =
  process.env["MIGRATIONS_DIR"] ??
  path.resolve(process.cwd(), "../../lib/db/migrations");

async function ensureTrackingTable(client: { query: (sql: string) => Promise<unknown> }) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

export async function runMigrations(): Promise<void> {
  let files: string[];
  try {
    const entries = await fs.readdir(MIGRATIONS_DIR);
    files = entries.filter((f) => f.endsWith(".sql")).sort();
  } catch (err) {
    logger.warn({ err: String(err), dir: MIGRATIONS_DIR }, "Migrations directory not found — skipping");
    return;
  }

  const client = await pool.connect();
  try {
    await ensureTrackingTable(client);

    for (const file of files) {
      const result = await client.query(
        "SELECT 1 FROM _migrations WHERE filename = $1",
        [file],
      );
      if ((result.rowCount ?? 0) > 0) {
        continue; // already applied
      }

      const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      logger.info({ migration: file }, "Applying database migration");

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO _migrations (filename) VALUES ($1)",
          [file],
        );
        await client.query("COMMIT");
        logger.info({ migration: file }, "Migration applied successfully");
      } catch (err) {
        await client.query("ROLLBACK");
        logger.error({ migration: file, err: String(err) }, "Migration failed — rolled back");
        throw err;
      }
    }
  } finally {
    client.release();
  }
}
