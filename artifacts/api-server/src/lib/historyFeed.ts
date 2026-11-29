import { db, impactRecordsTable as r } from "@workspace/db";
import { and, eq, isNotNull, sql, type SQL } from "drizzle-orm";

/**
 * Resolve twins against the entire filtered set BEFORE any detail-page limit.
 * PostgreSQL jsonb equality matches canonical stored JSON, without quadratic
 * application-side scans/serialization. Each twin selects one personal row.
 */
export function historyFeed(conditions: (SQL | undefined)[]) {
  const candidates = db.$with("history_candidates").as(db.select().from(r).where(and(...conditions)));
  const links = db.$with("history_links").as(db.select({
    twinId: candidates.id,
    orgId: candidates.submittedToOrgId,
    personalId: sql<number | null>`(
      SELECT p.id FROM history_candidates p
      WHERE NOT (p.source = 'member-submitted' AND p.submitted_to_org_id IS NOT NULL)
        AND (
          (p.result_json->>'orgRecordId') = ${candidates.id}::text
          OR ${candidates.sourceReportId} = p.id
          OR (p.source IN ('user', 'retrospective') AND p.entry_date = ${candidates.entryDate}
            AND p.activities_json = ${candidates.activitiesJson})
        )
      ORDER BY p.entry_date DESC, p.created_at DESC, p.id DESC LIMIT 1
    )`.as("personal_id"),
  }).from(candidates).where(and(eq(candidates.source, "member-submitted"), isNotNull(candidates.submittedToOrgId))));
  const canonical = sql`${r.id} IN (
    SELECT id FROM history_candidates WHERE id NOT IN
      (SELECT ${links.twinId} FROM ${links} WHERE ${links.personalId} IS NOT NULL)
  )`;
  return { candidates, links, canonical };
}
