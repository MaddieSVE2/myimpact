/**
 * Daily backup of the production database, run by the scheduler inside the
 * published app (see SCHEDULING.md).
 *
 * `pg_dump` output is gzipped and streamed straight into App Storage under
 * `<PRIVATE_OBJECT_DIR>/backups/prod-daily/`, so no copy of the data is
 * written to the server's disk. The newest PROD_BACKUP_KEEP backups are kept
 * and older ones deleted. A failure is emailed to BACKUP_NOTIFY_EMAIL, or to
 * the team inboxes when that is not set. jobs/backupWatch.ts covers the runs
 * that stop without failing.
 *
 * Only runs where REPLIT_DEPLOYMENT=1, because only there is DATABASE_URL the
 * production database (in the workspace it is the development database,
 * which `backup:db` covers). `--allow-non-production` overrides this for
 * testing.
 *
 * Restore: `pnpm --filter @workspace/api-server run backup:fetch <file name>`
 * downloads one, then `gunzip -c <file> | psql "<database url>"`.
 * `backup:restore-test` (scripts/restore-test.ts) proves a backup restores.
 */
import { spawn } from "child_process";
import { createGzip } from "zlib";
import { pipeline } from "stream/promises";
import { storage, parseObjectStorageDir, formatBytes, utcTimestamp } from "../scripts/_backup-utils.js";
import { getUncachableResendClient } from "../lib/resend.js";
import { ADMIN_NOTIFICATION_EMAILS } from "../lib/adminEmails.js";

export const PROD_BACKUP_KEEP = 30;
export const BACKUP_DIR = "backups/prod-daily/";
const FILE_PREFIX = "myimpact-prod-";
const FILE_SUFFIX = ".sql.gz";
const STDERR_LIMIT = 4000;

const baseName = (objectName: string) => objectName.slice(objectName.lastIndexOf("/") + 1);

/** The daily backups among `objectNames`, oldest first. Names carry a UTC timestamp, so they sort by age. */
function dailyBackups(objectNames: string[]): string[] {
  return objectNames
    .filter((n) => baseName(n).startsWith(FILE_PREFIX) && baseName(n).endsWith(FILE_SUFFIX))
    .sort();
}

/**
 * Which backups to delete so only the newest `keep` remain. Files that are
 * not daily backups are never touched.
 */
export function backupsToPrune(objectNames: string[], keep: number): string[] {
  const backups = dailyBackups(objectNames);
  return backups.slice(0, Math.max(0, backups.length - keep));
}

/** The newest daily backup among `objectNames`, or null when there is none. */
export function newestBackup(objectNames: string[]): string | null {
  return dailyBackups(objectNames).at(-1) ?? null;
}

/** When a daily backup was taken, read from its name, or null when the name is not one. */
export function backupTakenAt(objectName: string): Date | null {
  const base = baseName(objectName);
  if (!base.startsWith(FILE_PREFIX) || !base.endsWith(FILE_SUFFIX)) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})$/.exec(base.slice(FILE_PREFIX.length, -FILE_SUFFIX.length));
  if (!m) return null;
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])));
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * Who hears about a backup problem: BACKUP_NOTIFY_EMAIL, or the team inboxes
 * when it is not set, so the alert is never switched off by a missing setting.
 */
export function backupAlertRecipients(env: NodeJS.ProcessEnv = process.env): string | string[] {
  const to = (env.BACKUP_NOTIFY_EMAIL ?? "").trim();
  return to || ADMIN_NOTIFICATION_EMAILS;
}

/** Emails a backup problem. Resolves to false, having logged why, when it was not sent. */
export async function sendBackupAlert(subject: string, text: string): Promise<boolean> {
  try {
    const { client, fromEmail } = await getUncachableResendClient("internal");
    // Resend reports a refused send in its answer instead of throwing.
    const { error } = await client.emails.send({ from: fromEmail, to: backupAlertRecipients(), subject, text });
    if (error) {
      console.error("[database-backup] the alert email was refused:", error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error("[database-backup] could not send the alert email:", err);
    return false;
  }
}

/** Streams pg_dump through gzip into `destination`; rejects with pg_dump's stderr on failure. */
export async function dumpTo(databaseUrl: string, destination: NodeJS.WritableStream): Promise<void> {
  const proc = spawn(
    "pg_dump",
    ["--no-owner", "--no-privileges", "--clean", "--if-exists", "--quote-all-identifiers", databaseUrl],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < STDERR_LIMIT) stderr += chunk.toString();
  });
  const exited = new Promise<void>((resolve, reject) => {
    proc.on("error", (err: NodeJS.ErrnoException) =>
      reject(err.code === "ENOENT" ? new Error("pg_dump is not installed where the API runs") : err),
    );
    proc.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`pg_dump exited with ${code}: ${stderr.trim().slice(0, STDERR_LIMIT)}`)),
    );
  });
  // Wait for both, so a failed dump is never cleaned up while the upload is
  // still finishing.
  const [upload, dump] = await Promise.allSettled([pipeline(proc.stdout, createGzip(), destination), exited]);
  if (dump.status === "rejected") throw dump.reason;
  if (upload.status === "rejected") throw upload.reason;
}

async function notifyFailure(error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  await sendBackupAlert(
    "My Impact: daily database backup FAILED",
    `The daily production database backup failed at ${new Date().toISOString()}.\n\n${message}\n\nThe scheduler retries on the next run. Details are in the Replit deployment logs.`,
  );
}

export async function runDatabaseBackup(args: string[]): Promise<boolean> {
  // A refused workspace/test run is not a failed production backup.
  // Keep this outside the notification handler so it cannot send a false alert.
  if (process.env.REPLIT_DEPLOYMENT !== "1" && !args.includes("--allow-non-production")) {
    throw new Error("Refusing to run outside the published app: DATABASE_URL here is not the production database.");
  }
  try {
    const databaseUrl = process.env.DATABASE_URL;
    const privateDir = process.env.PRIVATE_OBJECT_DIR;
    if (!databaseUrl) throw new Error("DATABASE_URL is not set.");
    if (!privateDir) throw new Error("PRIVATE_OBJECT_DIR is not set. App Storage must be provisioned.");

    const { bucket: bucketName, prefix } = parseObjectStorageDir(privateDir);
    const bucket = storage.bucket(bucketName);
    const dir = `${prefix}/${BACKUP_DIR}`;
    const file = bucket.file(`${dir}${FILE_PREFIX}${utcTimestamp()}${FILE_SUFFIX}`);

    console.log(`[database-backup] dumping to gs://${bucketName}/${file.name}`);
    try {
      await dumpTo(databaseUrl, file.createWriteStream({ resumable: false, contentType: "application/gzip" }));
    } catch (err) {
      await file.delete({ ignoreNotFound: true }).catch(() => {});
      throw err;
    }

    const [meta] = await file.getMetadata();
    const size = Number(meta.size ?? 0);
    if (!(size > 0)) throw new Error(`Backup ${file.name} is empty after upload.`);
    console.log(`[database-backup] uploaded ${formatBytes(size)}`);

    const [existing] = await bucket.getFiles({ prefix: dir });
    const stale = backupsToPrune(existing.map((f) => f.name), PROD_BACKUP_KEEP);
    for (const name of stale) await bucket.file(name).delete({ ignoreNotFound: true });
    console.log(`[database-backup] done: ${existing.length - stale.length} kept, ${stale.length} deleted`);
    return true;
  } catch (err) {
    console.error("[database-backup] failed:", err);
    await notifyFailure(err);
    throw err;
  }
}
