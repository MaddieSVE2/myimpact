/**
 * Proves that a production backup can be restored. Loads the newest daily
 * backup (or a named one) from App Storage into a scratch database, checks
 * what arrived, then removes it again. Run from the workspace Shell:
 *
 *   pnpm --filter @workspace/api-server run backup:restore-test
 *   pnpm --filter @workspace/api-server run backup:restore-test myimpact-prod-<time>.sql.gz
 *
 * Flags:
 *   --database-url <url>  Restore into this database, which must be empty,
 *                         instead of creating a scratch one on the
 *                         development database's server.
 *   --keep                Leave the restored data in place afterwards.
 *
 * The backup holds members' personal data. It is streamed straight from App
 * Storage into the database, so nothing is written to disk, and the restored
 * copy is removed when the checks finish, pass or fail, unless --keep is set.
 *
 * It never restores into a database that already has tables, because the
 * dump drops and recreates every table it holds.
 *
 * Production can run a newer PostgreSQL than the development server. A dump
 * from a newer release may hold statements an older one refuses, so the
 * restore does not stop at the first error: every error is read, those that
 * only mean "this server is older" are counted and reported, and any other
 * error fails the test.
 */
import { spawn } from "child_process";
import { BACKUP_DIR, backupTakenAt, newestBackup } from "../jobs/databaseBackup.js";
import { BACKUP_STALE_AFTER_MS } from "../jobs/backupWatch.js";
import {
  storage,
  parseObjectStorageDir,
  formatBytes,
  scratchDatabaseUrl,
  sameDatabase,
  restoreDump,
  PSQL_NOT_INSTALLED as NO_PSQL,
  type RestoreOutcome,
} from "./_backup-utils.js";

/** Tables a working copy of the app cannot be without. */
const CORE_TABLES = ["users", "impact_records", "journal_entries", "organisations", "org_members"];
/** Core tables that hold rows in any real production database. */
const NEVER_EMPTY = ["users", "impact_records"];
const STDERR_LIMIT = 4000;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Runs psql against `url`, stopping at the first error. Resolves to its output; rejects with its error text. */
async function psql(url: string, args: string[]): Promise<string> {
  const proc = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-d", url, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  proc.stdout!.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  proc.stderr!.on("data", (chunk: Buffer) => {
    if (stderr.length < STDERR_LIMIT) stderr += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    proc.on("error", (err: NodeJS.ErrnoException) => reject(err.code === "ENOENT" ? new Error(NO_PSQL) : err));
    proc.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`psql exited with ${code}: ${stderr.trim().slice(0, STDERR_LIMIT)}`)),
    );
  });
  return stdout.trim();
}

const query = (url: string, sql: string) => psql(url, ["-At", "-F", "\t", "-c", sql]);

async function tableNames(url: string): Promise<string[]> {
  const out = await query(
    url,
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1",
  );
  return out ? out.split("\n") : [];
}

async function rowCounts(url: string, tables: string[]): Promise<Map<string, number>> {
  const sql = tables
    .map((t) => `SELECT '${t.replace(/'/g, "''")}', count(*) FROM public.${quoteIdent(t)}`)
    .join(" UNION ALL ");
  const out = await query(url, sql);
  return new Map(
    out.split("\n").map((line) => {
      const [table = "", count = "0"] = line.split("\t");
      return [table, Number(count)];
    }),
  );
}

function flagValue(argv: string[], flag: string): string | undefined {
  const i = argv.indexOf(flag);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function main(): Promise<boolean> {
  const argv = process.argv.slice(2).filter((a) => a !== "--");
  const keep = argv.includes("--keep");
  const givenUrl = flagValue(argv, "--database-url");
  const wanted = argv.find((a, i) => !a.startsWith("--") && argv[i - 1] !== "--database-url");

  if (process.env.REPLIT_DEPLOYMENT === "1") {
    throw new Error("Refusing to run inside the published app. Run this from the workspace Shell.");
  }
  const databaseUrl = process.env.DATABASE_URL;
  const privateDir = process.env.PRIVATE_OBJECT_DIR;
  if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
  if (!privateDir) throw new Error("PRIVATE_OBJECT_DIR is not set. App Storage must be provisioned.");
  if (argv.includes("--database-url") && !givenUrl) throw new Error("--database-url needs a connection string.");

  // 1. Pick the backup.
  const { bucket: bucketName, prefix } = parseObjectStorageDir(privateDir);
  const bucket = storage.bucket(bucketName);
  const [objects] = await bucket.getFiles({ prefix: `${prefix}/${BACKUP_DIR}` });
  const names = objects.map((o) => o.name);
  const name = wanted ? (names.find((n) => n.endsWith(`/${wanted}`)) ?? null) : newestBackup(names);
  if (!name) {
    throw new Error(
      wanted
        ? `No daily backup named "${wanted}" in gs://${bucketName}/${prefix}/${BACKUP_DIR}`
        : `No daily backups in gs://${bucketName}/${prefix}/${BACKUP_DIR}`,
    );
  }
  const file = bucket.file(name);
  const [meta] = await file.getMetadata();
  const takenAt = backupTakenAt(name);
  const ageHours = takenAt ? (Date.now() - takenAt.getTime()) / 3_600_000 : null;
  console.log(`[1/4] Backup: gs://${bucketName}/${name}`);
  console.log(`      ${formatBytes(Number(meta.size ?? 0))}, taken ${takenAt?.toISOString() ?? "at an unknown time"}`);

  const problems: string[] = [];
  if (!wanted && ageHours !== null && ageHours * 3_600_000 > BACKUP_STALE_AFTER_MS) {
    problems.push(`the newest backup is ${Math.round(ageHours)} hours old: the daily backup is not running`);
  }

  // 2. A database to restore into. Never one that already holds anything.
  const scratchName = `restore_test_${Date.now()}`;
  const target = givenUrl ?? scratchDatabaseUrl(databaseUrl, scratchName);
  if (sameDatabase(target, databaseUrl)) {
    throw new Error("Refusing to restore over the database at DATABASE_URL.");
  }
  if (givenUrl) {
    console.log("[2/4] Restoring into the database given with --database-url");
  } else {
    console.log(`[2/4] Creating scratch database ${scratchName}`);
    try {
      await psql(databaseUrl, ["-c", `CREATE DATABASE ${quoteIdent(scratchName)}`]);
    } catch (err) {
      throw new Error(
        `Could not create a scratch database (${err instanceof Error ? err.message : String(err)}). ` +
          "Create an empty database yourself and pass it with --database-url.",
        { cause: err },
      );
    }
  }

  let restored = false;
  let outcome: RestoreOutcome;
  let targetVersion: string;
  try {
    const existing = await tableNames(target);
    if (existing.length > 0) {
      throw new Error(
        `Refusing to restore: the target database already has ${existing.length} table(s). It must be empty.`,
      );
    }

    // 3. Restore, reading every error psql reports.
    console.log("[3/4] Restoring (gunzip | psql)...");
    const started = Date.now();
    restored = true;
    outcome = await restoreDump(target, file.createReadStream());
    targetVersion = await query(target, "SHOW server_version");
    console.log(`      Finished in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    console.log(`      Backup is from PostgreSQL ${outcome.dumpedFrom ?? "(unknown)"}; this server is ${targetVersion}`);
    if (outcome.olderServerOnly > 0) {
      console.log(
        `      ${outcome.olderServerOnly} statement(s) setting "pg_attver" were refused: this server is older than the backup's`,
      );
    }
    if (outcome.unexpected > 0) {
      problems.push(
        `the restore reported ${outcome.unexpected} error(s); the first was: ${outcome.firstUnexpected}`,
      );
    }

    // 4. Check what arrived.
    console.log("[4/4] Checking the restored database");
    const tables = await tableNames(target);
    const counts = tables.length > 0 ? await rowCounts(target, tables) : new Map<string, number>();
    const width = Math.max(...tables.map((t) => t.length), 5);
    for (const t of tables) console.log(`      ${t.padEnd(width)}  ${counts.get(t) ?? 0}`);
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
    console.log(`      ${tables.length} tables, ${total} rows`);

    for (const t of CORE_TABLES) {
      if (!tables.includes(t)) problems.push(`table "${t}" is missing`);
    }
    for (const t of NEVER_EMPTY) {
      if (tables.includes(t) && (counts.get(t) ?? 0) === 0) problems.push(`table "${t}" is empty`);
    }
    if (tables.includes("users")) {
      const newest = await query(target, "SELECT max(created_at) FROM public.users");
      console.log(`      Newest member joined ${newest || "(none)"}`);
    }
  } finally {
    // The restored copy is production personal data: do not leave it behind.
    if (keep) {
      console.log("\n--keep: the restored data has been left in place. It is production personal data; remove it when done.");
    } else if (!givenUrl) {
      await psql(databaseUrl, ["-c", `DROP DATABASE IF EXISTS ${quoteIdent(scratchName)} WITH (FORCE)`])
        .then(() => console.log(`\nDropped scratch database ${scratchName}`))
        .catch((err) =>
          console.error(`\nCOULD NOT DROP scratch database ${scratchName}. It holds production data: drop it by hand.`, err),
        );
    } else if (restored) {
      // It was empty before this run, so everything in it came from the backup.
      await psql(target, ["-c", "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"])
        .then(() => console.log("\nEmptied the target database again"))
        .catch((err) =>
          console.error("\nCOULD NOT EMPTY the target database. It holds production data: clear it by hand.", err),
        );
    }
  }

  if (problems.length > 0) {
    console.error("\nRESTORE TEST FAILED:");
    for (const p of problems) console.error(` - ${p}`);
    return false;
  }
  console.log("\nRESTORE TEST PASSED: the backup restores and holds the core tables.");
  if (outcome.olderServerOnly > 0) {
    console.log(
      `\nNote: ${outcome.olderServerOnly} statement(s) were refused because this server (PostgreSQL ${targetVersion}) is older than\n` +
        `the one the backup came from (${outcome.dumpedFrom ?? "unknown"}). They set "pg_attver", an internal option newer\n` +
        "releases keep for each column, and hold no rows. Everything else restored without error. A real\n" +
        "restore should go into a server at least as new as production, where these statements apply.",
    );
  }
  return true;
}

main()
  .then((ok) => {
    if (!ok) process.exitCode = 1;
  })
  .catch((err) => {
    console.error("\nRESTORE TEST FAILED:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
