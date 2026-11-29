import { beforeEach, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { count, eq, sql } from "drizzle-orm";

const state = vi.hoisted(() => ({ query: vi.fn(async (..._args: unknown[]) => ({ rows: [] as unknown[][] })) }));
vi.mock("@workspace/db", async () => {
  const schema = await import("../../../lib/db/src/schema/index.js");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  return { ...schema, db: drizzle({ query: state.query } as any, { schema }) };
});
vi.mock("../src/lib/push.js", () => ({ sendPushToUser: vi.fn(async () => 0) }));

const { db, impactRecordsTable: records, orgMembersTable: members } = await import("@workspace/db");
const { historyFeed } = await import("../src/lib/historyFeed.js");
const { challengeProgress } = await import("../src/lib/challengeProgress.js");
const { canonicalActivityDate, validDay } = await import("../src/lib/activityDate.js");
const { pendingRecordsCondition } = await import("../src/lib/pendingRecords.js");
const { computeStreak, runPushReminders } = await import("../src/jobs/pushReminders.js");
const { summarizeOrgActivities } = await import("../src/lib/orgActivitySummary.js");
const { summarizeSurvey } = await import("../src/routes/org-surveys.js");
import { readPage, beforeCursor, encodeCursor } from "../src/lib/feedPage.js";
import { computeSkillsBreakdown } from "../../my-impact/src/lib/skills.js";
import { computeSdgBreakdown, type DemoActivity } from "../../my-impact/src/lib/org-demo-mock.js";
import type { OrgSharingContext } from "../src/lib/orgSharing.js";

const dialect = new PgDialect();
const queryText = () => {
  const query = state.query.mock.calls[0]?.[0] as { text: string };
  return query.text;
};
beforeEach(() => { state.query.mockReset().mockResolvedValue({ rows: [] }); });

describe("bounded feed queries", () => {
  it("preserves microseconds and the ID tie-breaker in cursor parameters", () => {
    const keys = ["2026-10-01 10:00:00.123456", "2026-10-01 10:00:00.123457", "12"];
    const page = readPage({ limit: "2", cursor: encodeCursor(keys) });
    expect(page).toEqual({ limit: 2, cursor: keys });
    const q = dialect.sqlToQuery(beforeCursor([sql`entry_date`, sql`created_at`, sql`id`], page.cursor)!);
    expect(q.sql).toContain("(entry_date, created_at, id) <");
    expect(q.params).toEqual(keys);
  });
  it.each([0, -1, 101, 2.5, "no"])("rejects invalid page size %s", limit => {
    expect(() => readPage({ limit })).toThrow("Invalid page size");
  });
  it("rejects corrupt, wrong-shape and non-timestamp cursors", () => {
    expect(() => readPage({ cursor: "not-json" })).toThrow("Invalid cursor");
    expect(() => beforeCursor([sql`id`], ["invalid"])).toThrow("Invalid cursor");
    expect(() => beforeCursor([sql`date`, sql`id`], ["2026-01-01 00:00:00"])).toThrow("Invalid cursor");
  });
  it("resolves explicit and legacy twins in the filtered CTE, before limiting the feed", () => {
    const feed = historyFeed([eq(records.userId, "person")]);
    const q = db.with(feed.candidates, feed.links).select({ id: records.id }).from(records)
      .where(feed.canonical).orderBy(records.entryDate, records.createdAt, records.id).limit(3).toSQL();
    expect(q.sql).toContain('with "history_candidates" as');
    expect(q.sql).toContain('"history_links" as');
    expect(q.sql).toContain("p.result_json->>'orgRecordId'");
    expect(q.sql).toContain("p.activities_json =");
    expect(q.sql).toContain('p.id');
    expect(q.sql.indexOf("NOT IN")).toBeLessThan(q.sql.lastIndexOf("limit"));
    expect(q.params).toContain("person");
  });
});

describe("challenge batching", () => {
  it("executes one projected grouped query for forty overlapping challenges", async () => {
    const challenges = Array.from({ length: 40 }, (_, i) => ({
      id: `challenge-${i}`, scope: "personal", orgId: null, goalType: i % 2 ? "hours" : "social_value",
    }));
    await challengeProgress(challenges as any, "me");
    expect(state.query).toHaveBeenCalledTimes(1);
    const q = queryText();
    expect(q).toContain('inner join "challenge_participants"');
    expect(q).toContain('group by "challenges"."id"');
    expect(q).toContain('"impact_records"."entry_date" >= "challenges"."start_date"');
    expect(q).toContain('"impact_records"."created_at" <= "challenges"."end_date"');
    expect(q).toContain("jsonb_typeof");
    expect(q).not.toContain("activities_json");
    expect(q).not.toContain("select *");
  });
  it("uses the canonical consent/twin predicate for consented organisations", async () => {
    const ctx: OrgSharingContext = {
      orgId: "org", mode: "consented_logging", revoked: false, sections: {} as any,
      memberIds: ["member"], shareFromByUser: new Map([["member", new Date("2026-01-01")]]),
      formerMembers: new Map(),
    };
    await challengeProgress([{ id: "ch", scope: "org", orgId: "org" }] as any, "me", new Map([["org", ctx]]));
    expect(queryText()).toContain("org_twin");
    expect(queryText()).toContain('"impact_records"."entry_date" >=');
  });
  it("does not query activities for an empty page", async () => {
    await challengeProgress([], "me");
    expect(state.query).not.toHaveBeenCalled();
  });
});

describe("organisation activity and approval queries", () => {
  it("counts pending rows with membership windows and an all-state anti-join", () => {
    const q = db.select({ count: count() }).from(records).where(pendingRecordsCondition("org")).toSQL();
    expect(q.sql).toContain("NOT EXISTS (SELECT 1 FROM record_verifications");
    expect(q.sql).toContain("BETWEEN f.joined_at AND f.deactivated_at");
    expect(q.sql).toContain("f.hours_withdrawn_at IS NULL");
    expect(q.sql).toContain("org_twin");
    expect(q.sql).not.toContain("v.status");
    expect(q.sql).not.toContain("activities_json,");
    expect(q.sql.startsWith("select count(*)")).toBe(true);
  });
  it("guards attestation JSON date casts and falls back for invalid dates", () => {
    const q = dialect.sqlToQuery(canonicalActivityDate());
    expect(q.sql).toContain("make_date");
    expect(q.sql).toContain("attested_at");
    expect(q.sql).toContain("entry_date");
    expect(validDay("2026-02-30")).toBe(false);
    expect(validDay("2024-02-29")).toBe(true);
    expect(validDay("2026-01-01T00:00:00Z")).toBe(false);
  });
  it("matches existing skill and SDG inference without returning member identities", () => {
    const lines = [
      { memberId: "a", category: "Education", activity: "STEM workshop", hours: 3, socialValueGBP: 40 },
      { memberId: "a", category: "Arts & Culture", activity: "Community event", hours: 2, socialValueGBP: 20 },
      { memberId: "b", category: "Health", activity: "Mentoring", hours: 1.5, socialValueGBP: 30 },
      { memberId: "b", category: "Sport & Active", activity: "Football coaching", hours: 1, socialValueGBP: 10 },
    ];
    const summary = summarizeOrgActivities(lines);
    expect(summary.skills).toEqual(computeSkillsBreakdown(lines));
    expect(summary.sdgs).toEqual(computeSdgBreakdown(lines as DemoActivity[]));
    expect(summary.sdgs.find(s => s.number === 4)?.members).toBe(1);
    expect(JSON.stringify(summary)).not.toContain("memberId");
  });
  it("adds a non-unique user-leading membership index while retaining org/user uniqueness", () => {
    const config = getTableConfig(members);
    expect(config.indexes.some(i => i.config.name === "org_members_user_status_idx" && !i.config.unique)).toBe(true);
    expect(config.uniqueConstraints.some(c => c.name === "org_members_membership_unique")).toBe(true);
  });
});

describe("push reminder batches", () => {
  it("does only one eligibility query when nobody can receive push", async () => {
    await runPushReminders([]);
    expect(state.query).toHaveBeenCalledTimes(1);
    const q = queryText();
    expect(q).toContain('FROM "push_subscriptions"');
    expect(q).toContain('"push_preferences"."paused_until"');
    expect(q).toContain("uni-synth-%");
    expect(q).not.toContain("created_at");
  });
  it("counts UTC days rather than individual rows in the streak", () => {
    const now = new Date("2026-11-29T20:00:00Z");
    const days = ["2026-11-28", "2026-11-28", "2026-11-27", "2026-11-26", "2025-01-01"];
    expect(computeStreak(days.map(d => ({ createdAt: new Date(`${d}T23:00:00Z`) })), now))
      .toEqual({ length: 3, loggedToday: false, loggedYesterday: true });
  });
});

describe("pulse aggregation", () => {
  it("preserves all-time distributions, weighted averages and ordered windows", () => {
    const result = summarizeSurvey([
      { surveyId: "s", windowKey: "2026-11", rating: 5, count: 4 },
      { surveyId: "s", windowKey: "2026-10", rating: 1, count: 1 },
      { surveyId: "s", windowKey: "2026-11", rating: 2, count: 1 },
    ], "monthly");
    expect(result.totals).toEqual({ responses: 6, average: 3.83 });
    expect(result.trend.map(w => [w.windowKey, w.count, w.average])).toEqual([
      ["2026-10", 1, 1], ["2026-11", 5, 4.4],
    ]);
    expect(result.distribution.map(d => d.count)).toEqual([1, 1, 0, 0, 4]);
  });
});
