import { impactRecordsTable as r } from "@workspace/db";
import { and, sql } from "drizzle-orm";
import { notOrgTwinCondition, onlyThisOrgsSubmissionsCondition } from "./orgSharing.js";

export function eligibleRecordsCondition(orgId: string) {
  return and(
    onlyThisOrgsSubmissionsCondition(orgId), notOrgTwinCondition(orgId),
    sql`(
      EXISTS (SELECT 1 FROM org_members m WHERE m.org_id = ${orgId}
        AND m.user_id = ${r.userId} AND ${r.createdAt} >= m.joined_at
        AND NOT EXISTS (SELECT 1 FROM org_deactivated_members f WHERE f.org_id = ${orgId}
          AND f.user_id = m.user_id AND f.hours_withdrawn_at IS NULL))
      OR EXISTS (SELECT 1 FROM org_deactivated_members f WHERE f.org_id = ${orgId}
        AND f.user_id = ${r.userId} AND f.hours_withdrawn_at IS NULL
        AND ${r.createdAt} BETWEEN f.joined_at AND f.deactivated_at)
    )`,
  )!;
}

/** A verification in ANY state removes a record from pending. */
export function pendingRecordsCondition(orgId: string) {
  return and(eligibleRecordsCondition(orgId),
    sql`NOT EXISTS (SELECT 1 FROM record_verifications v WHERE v.org_id = ${orgId}
      AND v.record_id = ${r.id})`)!;
}
