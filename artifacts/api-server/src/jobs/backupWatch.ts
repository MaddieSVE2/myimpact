/**
 * Notices when the daily production backup has stopped succeeding.
 *
 * A backup that fails emails by itself (jobs/databaseBackup.ts). One that
 * never finishes sends nothing: the instance was stopped part-way through the
 * dump, or the job has stopped being reached. So every scheduler call also
 * checks how long ago a backup last succeeded and emails when that is too
 * long, at most once a day. If nothing calls the scheduler at all, this
 * cannot run either: cron-job.org's own failure notification covers that.
 */
import { db, aiAlertStateTable } from "@workspace/db";
import { inArray, sql } from "drizzle-orm";
import { jobSuccessKey } from "../lib/scheduledJobs.js";
import { sendBackupAlert } from "./databaseBackup.js";

const HOUR_MS = 60 * 60 * 1000;

/** The backup is daily and retries 6 hours after a failure, so this is two missed days. */
export const BACKUP_STALE_AFTER_MS = 48 * HOUR_MS;
const ALERT_COOLDOWN_MS = 24 * HOUR_MS;

const SUCCESS_KEY = jobSuccessKey("database-backup");
const ALERT_KEY = "scheduled_job:database-backup:stale-alert";

/** True when no backup has ever succeeded, or the last one is older than BACKUP_STALE_AFTER_MS. */
export function isBackupStale(lastSuccess: Date | null, now: Date): boolean {
  return lastSuccess === null || now.getTime() - lastSuccess.getTime() > BACKUP_STALE_AFTER_MS;
}

/**
 * Emails when the production backup is stale. Resolves to whether it is
 * stale. Only checks in the published app, since only there are backups
 * taken, and never throws: a problem here must not fail the scheduler call.
 */
export async function warnIfBackupStale(now = new Date()): Promise<boolean> {
  if (process.env.REPLIT_DEPLOYMENT !== "1") return false;
  try {
    const rows = await db
      .select()
      .from(aiAlertStateTable)
      .where(inArray(aiAlertStateTable.key, [SUCCESS_KEY, ALERT_KEY]));
    const at = new Map(rows.map((r) => [r.key, r.lastSentAt]));
    const lastSuccess = at.get(SUCCESS_KEY) ?? null;
    if (!isBackupStale(lastSuccess, now)) return false;

    const since = lastSuccess ? `since ${lastSuccess.toISOString()}` : "on record";
    console.error(`[database-backup] STALE: no successful production backup ${since}`);

    const lastAlert = at.get(ALERT_KEY) ?? null;
    if (lastAlert && now.getTime() - lastAlert.getTime() < ALERT_COOLDOWN_MS) return true;

    const sent = await sendBackupAlert(
      "My Impact: no database backup for over 48 hours",
      `There has been no successful production database backup ${since}.\n\n` +
        "The daily backup is not finishing. Check the Replit deployment logs for [database-backup] and " +
        "[scheduled-jobs], then run it by hand from GitHub: Actions, Scheduled jobs, Run workflow, " +
        "database-backup.\n\nThis reminder repeats once a day until a backup succeeds.",
    );
    if (sent) {
      await db.execute(sql`
        INSERT INTO ai_alert_state (key, last_sent_at)
        VALUES (${ALERT_KEY}, NOW())
        ON CONFLICT (key) DO UPDATE SET last_sent_at = NOW()
      `);
    }
    return true;
  } catch (err) {
    console.error("[database-backup] could not check when the last backup succeeded:", err);
    return false;
  }
}
