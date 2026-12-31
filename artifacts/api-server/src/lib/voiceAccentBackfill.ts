import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Keeps British as the column default for Sidekick's spoken replies
 * (migration 0035 created the column with 'neutral'). Runs inside the
 * deployed app because the production database is not reachable from
 * development. Safe on every boot: the ALTER is a no-op once applied.
 *
 * It no longer rewrites rows. From July to December 2026 it also set every
 * user on 'neutral' to 'british' on each start, to move people off the old
 * default. But 'neutral' is also a choice ("Standard" in Settings), so each
 * restart undid it for everyone who had picked it. The old default was
 * moved long ago, so a row on 'neutral' now is someone's choice.
 */
export async function runVoiceAccentBackfill(): Promise<void> {
  await db.execute(sql`ALTER TABLE users ALTER COLUMN voice_accent SET DEFAULT 'british'`);
}
