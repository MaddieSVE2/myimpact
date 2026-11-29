import { db, challengesTable as c, challengeParticipantsTable as p, impactRecordsTable as r } from "@workspace/db";
import { and, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { getOrgSharingContext, sharedRecordsCondition, type OrgSharingContext } from "./orgSharing.js";

// Do not substitute scalar total columns: older calculations use result_json.
export const resultNumber = (key: "totalValue" | "totalHours") =>
  sql`CASE WHEN jsonb_typeof(${r.resultJson}->${key}) = 'number'
    THEN (${r.resultJson}->>${key})::numeric ELSE 0 END`;

/** One grouped join for a bounded challenge page, never one activity read per challenge. */
export async function challengeProgress(
  challenges: (typeof c.$inferSelect)[],
  userId: string,
  contexts = new Map<string, OrgSharingContext>(),
) {
  const result = new Map<string, { total: number; mine: number }>();
  if (!challenges.length) return result;
  for (const orgId of new Set(challenges.flatMap(x => x.scope === "org" && x.orgId ? [x.orgId] : []))) {
    if (!contexts.has(orgId)) contexts.set(orgId, await getOrgSharingContext(orgId));
  }
  const visibility = challenges.map(ch => {
    const ctx = ch.orgId ? contexts.get(ch.orgId) : undefined;
    return and(eq(c.id, ch.id), ch.scope !== "org" || !ctx ? sql`true`
      : ctx.mode === "explicit_submission" ? eq(r.submittedToOrgId, ch.orgId!)
      : sharedRecordsCondition(ctx) ?? sql`false`)!;
  });
  const contribution = sql`CASE WHEN ${c.goalType} = 'hours' THEN ${resultNumber("totalHours")} ELSE ${resultNumber("totalValue")} END`;
  const rows = await db.select({
    id: c.id,
    total: sql<number>`coalesce(sum(${contribution}), 0)`.mapWith(Number),
    mine: sql<number>`coalesce(sum(CASE WHEN ${r.userId} = ${userId} THEN ${contribution} ELSE 0 END), 0)`.mapWith(Number),
  }).from(c)
    .innerJoin(p, eq(p.challengeId, c.id))
    .innerJoin(r, and(eq(r.userId, p.userId), gte(r.entryDate, c.startDate), lte(r.entryDate, c.endDate), lte(r.createdAt, c.endDate)))
    .where(and(inArray(c.id, challenges.map(ch => ch.id)), or(...visibility)))
    .groupBy(c.id);
  for (const row of rows) result.set(row.id, { total: row.total, mine: row.mine });
  return result;
}
