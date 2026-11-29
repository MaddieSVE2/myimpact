/**
 * Daily push-reminder dispatcher.
 *
 * Pages through eligible push subscribers, reading recent streak days and
 * due-template inputs in batches before deciding which reminders to send.
 *
 *  - streak-at-risk:  user has logged on each of the last N consecutive days
 *                     (N >= 3), did NOT log today, and it is past 18:00 UTC.
 *  - recurringDue:    a recurring template has a due occurrence dated today
 *                     (not yet confirmed or skipped).
 *
 * Run once a day, after 18:00 UTC, by the scheduler (src/jobs/runner.ts). Running
 * it more often would repeat the same pushes: neither trigger records a send.
 * Honours per-user push preferences (toggles + pause-until) automatically
 * because dispatch goes through `sendPushToUser`.
 *
 * Flags:
 *   --dry-run            Compute candidates but skip web-push delivery.
 *   --user-email <addr>  Limit to a single user, useful for manual runs.
 */
import { db, usersTable, impactRecordsTable, recurringTemplatesTable, pushPreferencesTable, pushSubscriptionsTable } from "@workspace/db";
import { eq, and, gt, gte, lt, asc, inArray, sql } from "drizzle-orm";
import { sendPushToUser } from "../lib/push.js";
import { dueOccurrence, startOfDayUTC } from "../lib/recurringSchedule.js";

interface Options {
  dryRun: boolean;
  singleUserEmail?: string;
}
function parseStringArg(args: string[], name: string): string | undefined {
  const idx = args.findIndex((a) => a === name || a.startsWith(`${name}=`));
  if (idx === -1) return undefined;
  if (args[idx]!.includes("=")) return args[idx]!.split("=").slice(1).join("=");
  return args[idx + 1];
}

function startOfDay(d: Date): Date {
  return startOfDayUTC(d);
}

async function loadCandidateUsers(opts: Options, today: Date, after?: string) {
  // Seeded students never sign in, so they have no device to push to. With
  // thousands of them, checking each one's streak would dominate the run.
  return db.select({ id: usersTable.id, email: usersTable.email, triggers: pushPreferencesTable.triggers })
    .from(usersTable).leftJoin(pushPreferencesTable, eq(pushPreferencesTable.userId, usersTable.id))
    .where(and(
      after ? gt(usersTable.id, after) : undefined,
      sql`lower(${usersTable.email}) NOT LIKE 'synth-member-%'
        AND lower(${usersTable.email}) NOT LIKE 'uni-synth-%'
        AND lower(${usersTable.email}) NOT LIKE '%@demo-organisation.org'
        AND lower(${usersTable.email}) NOT LIKE '%@myimpact-university.org'`,
      opts.singleUserEmail ? sql`lower(${usersTable.email}) = ${opts.singleUserEmail.trim().toLowerCase()}` : undefined,
      // Explicit diagnostics may inspect users without devices. Normal daily
      // runs do not calculate anything for accounts that cannot receive push.
      opts.dryRun || opts.singleUserEmail ? undefined : sql`EXISTS (
        SELECT 1 FROM ${pushSubscriptionsTable} WHERE ${pushSubscriptionsTable.userId} = ${usersTable.id})`,
      opts.dryRun || opts.singleUserEmail ? undefined : sql`coalesce(${pushPreferencesTable.enabled}, true)
        AND (${pushPreferencesTable.pausedUntil} IS NULL OR ${pushPreferencesTable.pausedUntil} <= ${today})
        AND (coalesce(${pushPreferencesTable.triggers}->>'streakAtRisk', 'true') <> 'false'
          OR coalesce(${pushPreferencesTable.triggers}->>'recurringDue', 'true') <> 'false')`,
    )).orderBy(asc(usersTable.id)).limit(100);
}

/**
 * Compute the user's current daily logging streak (number of consecutive
 * past days, ending today or yesterday, with at least one impact record).
 *
 * Returns:
 *   { length: number, loggedToday: boolean, loggedYesterday: boolean }
 */
export function computeStreak(records: Array<{ createdAt: Date }>, today: Date) {
  const earliest = new Date(today);
  earliest.setDate(earliest.getDate() - 30);

  const days = new Set<string>();
  for (const r of records) {
    const d = startOfDay(r.createdAt);
    if (d >= earliest && d <= today) days.add(d.toISOString().slice(0, 10));
  }

  const isoToday = startOfDay(today).toISOString().slice(0, 10);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const isoYesterday = startOfDay(yesterday).toISOString().slice(0, 10);

  const loggedToday = days.has(isoToday);
  const loggedYesterday = days.has(isoYesterday);

  // Walk backwards from yesterday counting the streak (today doesn't break it
  // — it could be made tonight). If today is logged we still want to know
  // the length so we don't push.
  let length = 0;
  const cursor = new Date(today);
  if (!loggedToday) {
    cursor.setDate(cursor.getDate() - 1);
  }
  while (true) {
    const iso = startOfDay(cursor).toISOString().slice(0, 10);
    if (!days.has(iso)) break;
    length++;
    cursor.setDate(cursor.getDate() - 1);
  }

  return { length, loggedToday, loggedYesterday };
}

async function dispatchStreakAtRisk(userId: string, today: Date, opts: Options, records: Array<{ createdAt: Date }>): Promise<boolean> {
  const streak = computeStreak(records, today);
  // Only nudge once the streak is meaningful and the user hasn't yet logged
  // today. We send late afternoon onwards (caller decides scheduling).
  if (streak.loggedToday) return false;
  if (streak.length < 3) return false;
  // After 18:00 UTC only — assumes scheduled run respects this.
  if (today.getUTCHours() < 18) return false;

  const title = `Keep your ${streak.length}-day streak alive`;
  const body = `Two minutes is all it takes — log today's contribution to keep it going.`;

  if (opts.dryRun) {
    console.log(`      [dry-run] streakAtRisk → ${userId} (${streak.length}-day)`);
    return true;
  }
  const sent = await sendPushToUser(userId, {
    title,
    body,
    url: "/wizard/actions",
    type: "streakAtRisk",
    tag: `streak-${userId}-${today.toISOString().slice(0, 10)}`,
  });
  return sent > 0;
}

type ReminderTemplate = { userId: string; label: string; cadence: string; dayOfPeriod: number; anchorDate: Date; lastConfirmedAt: Date | null; lastSkippedAt: Date | null };
async function dispatchRecurringDue(userId: string, today: Date, opts: Options, templates: ReminderTemplate[]): Promise<boolean> {
  if (templates.length === 0) return false;

  // Same rule as the app (lib/recurringSchedule.ts), narrowed to occurrences
  // that fall today: one nudge per occurrence, on its day. An occurrence the
  // user has confirmed or skipped is not due.
  const isoToday = today.toISOString().slice(0, 10);
  const dueLabels = templates
    .filter((t) => dueOccurrence(t, today)?.toISOString().slice(0, 10) === isoToday)
    .map((t) => t.label);

  if (dueLabels.length === 0) return false;

  const title = dueLabels.length === 1 ? `Time to log: ${dueLabels[0]}` : `${dueLabels.length} regular activities are due`;
  const body =
    dueLabels.length === 1
      ? `Open My Impact to log "${dueLabels[0]}" with one tap.`
      : `Open My Impact to log them with one tap each.`;

  if (opts.dryRun) {
    console.log(`      [dry-run] recurringDue → ${userId} (${dueLabels.join(", ")})`);
    return true;
  }
  const sent = await sendPushToUser(userId, {
    title,
    body,
    url: "/",
    type: "recurringDue",
    tag: `recurring-${userId}-${today.toISOString().slice(0, 10)}`,
  });
  return sent > 0;
}

/** Sends today's streak and recurring-activity pushes. `args` takes the flags above. */
export async function runPushReminders(args: string[]): Promise<boolean> {
  const argv = args.filter((a) => a !== "--");
  const argSet = new Set(argv);
  const opts: Options = {
    dryRun: argSet.has("--dry-run"),
    singleUserEmail: parseStringArg(argv, "--user-email"),
  };

  const today = new Date();
  console.log(`[push-reminders] running for ${today.toISOString()}${opts.dryRun ? " (DRY RUN)" : ""}`);

  let streaksSent = 0;
  let recurringSent = 0;
  let errors = 0;

  let after: string | undefined;
  let candidates = 0;
  while (true) {
    const users = await loadCandidateUsers(opts, today, after);
    if (!users.length) break;
    candidates += users.length;
    const ids = users.map(u => u.id);
    const earliest = startOfDay(today);
    earliest.setUTCDate(earliest.getUTCDate() - 30);
    const tomorrow = startOfDay(today);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const [records, templates] = await Promise.all([
      db.select({ userId: impactRecordsTable.userId, createdAt: impactRecordsTable.createdAt })
        .from(impactRecordsTable).where(and(inArray(impactRecordsTable.userId, ids),
          gte(impactRecordsTable.createdAt, earliest), lt(impactRecordsTable.createdAt, tomorrow))),
      db.select({ userId: recurringTemplatesTable.userId, label: recurringTemplatesTable.label,
        cadence: recurringTemplatesTable.cadence, dayOfPeriod: recurringTemplatesTable.dayOfPeriod,
        anchorDate: recurringTemplatesTable.anchorDate, lastConfirmedAt: recurringTemplatesTable.lastConfirmedAt,
        lastSkippedAt: recurringTemplatesTable.lastSkippedAt,
      }).from(recurringTemplatesTable).where(inArray(recurringTemplatesTable.userId, ids)),
    ]);
    const daysByUser = new Map<string, typeof records>();
    for (const r of records) {
      const list = daysByUser.get(r.userId) ?? [];
      list.push(r); daysByUser.set(r.userId, list);
    }
    const templatesByUser = new Map<string, typeof templates>();
    for (const t of templates) {
      const list = templatesByUser.get(t.userId) ?? [];
      list.push(t); templatesByUser.set(t.userId, list);
    }
    for (const user of users) {
      try {
        const triggers = opts.dryRun ? null : user.triggers as { streakAtRisk?: boolean; recurringDue?: boolean } | null;
        if (triggers?.streakAtRisk !== false && await dispatchStreakAtRisk(user.id, today, opts, daysByUser.get(user.id) ?? [])) streaksSent++;
        if (triggers?.recurringDue !== false && await dispatchRecurringDue(user.id, today, opts, templatesByUser.get(user.id) ?? [])) recurringSent++;
      } catch (err) {
        errors++;
        console.error(`[push-reminders] ${user.email}:`, (err as Error)?.message);
      }
    }
    after = users.at(-1)!.id;
  }
  console.log(`[push-reminders] ${candidates} candidate user(s)`);

  console.log(
    `[push-reminders] done — streakAtRisk: ${streaksSent}, recurringDue: ${recurringSent}, errors: ${errors}`,
  );

  return true;
}
