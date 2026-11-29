import { impactRecordsTable as r } from "@workspace/db";
import { sql } from "drizzle-orm";

/** Invalid attestation dates fall back without unsafe casts of arbitrary JSON. */
export function canonicalActivityDate() {
  const raw = sql`(${r.resultJson}->>'occurredAt')`;
  const fallback = sql`to_char(coalesce(${r.attestedAt}, ${r.createdAt}), 'YYYY-MM-DD')`;
  const normalized = sql`to_char(make_date(substring(${raw}, 1, 4)::integer,
    substring(${raw}, 6, 2)::integer, 1) + (substring(${raw}, 9, 2)::integer - 1), 'YYYY-MM-DD')`;
  return sql<string>`CASE WHEN ${r.source} = 'org-attested' THEN
    CASE WHEN ${raw} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])($|T)'
      AND substring(${raw}, 1, 4) <> '0000' THEN
      CASE WHEN ${normalized} = left(${raw}, 10) THEN left(${raw}, 10) ELSE ${fallback} END
      ELSE ${fallback} END
    ELSE to_char(coalesce(${r.entryDate}, ${r.submittedToOrgAt}, ${r.createdAt}), 'YYYY-MM-DD') END`;
}

export function validDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
