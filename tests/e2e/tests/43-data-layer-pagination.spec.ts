import { test, expect } from "@playwright/test";
import { TestApi, uniqueEmail } from "../helpers/api";
import { signInWithMagicLink } from "../helpers/auth";

test("history paginates canonical records and loads full details only on expansion", async ({ page, baseURL }) => {
  test.setTimeout(90_000);
  const api = await TestApi.create({ baseURL: baseURL! });
  const email = uniqueEmail("paged-history");
  let orgId: string | undefined;
  try {
    await api.resetUser(email);
    await signInWithMagicLink(page, api, email);
    const { user } = await (await page.request.get("/api/auth/me")).json();
    const org = await api.createOrg(`Paged history ${Date.now()}`, "charity");
    orgId = org.orgId;
    await api.seedApprovedRegistration({ orgName: org.orgName, contactEmail: email, inviteCode: org.inviteCode });
    expect((await page.request.post("/api/org/join", { data: { inviteCode: org.inviteCode, orgId } })).ok()).toBe(true);
    const shared = await page.request.post("/api/org/member-submit", { data: {
      name: "Shared activity", activityDate: "2026-06-15", saveToPersonal: true,
      activities: [{ activityId: "litter_picking", quantity: 2, hoursPerYear: 2 }],
    } });
    expect(shared.ok(), await shared.text()).toBe(true);
    const anotherShared = await page.request.post("/api/org/member-submit", { data: {
      name: "Second shared activity", activityDate: "2026-06-16", saveToPersonal: true,
      activities: [{ activityId: "litter_picking", quantity: 3, hoursPerYear: 3 }],
    } });
    expect(anotherShared.ok(), await anotherShared.text()).toBe(true);
    for (let i = 1; i <= 6; i++) {
      const saved = await page.request.post("/api/impact/save", { data: {
        userId: user.id, name: `Paged record ${i}`, entryDate: `2026-11-0${i}`, kind: "quick_log",
        activities: [{ activityId: "litter_picking", quantity: i, hoursPerYear: i }],
        donationsGBP: 0, additionalVolunteerHours: 0,
      } });
      expect(saved.ok(), await saved.text()).toBe(true);
    }
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await page.request.get(`/api/impact/history?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(response.ok(), await response.text()).toBe(true);
      const data: { records: Array<{ id: string }>; nextCursor: string | null } = await response.json();
      expect(data.records.length).toBeLessThanOrEqual(2);
      ids.push(...data.records.map((r: { id: string }) => r.id));
      cursor = data.nextCursor;
      expect(ids.length).toBeLessThanOrEqual(8);
    } while (cursor);
    expect(ids).toHaveLength(8);
    expect(new Set(ids).size).toBe(8);
    const summary = await (await page.request.get("/api/impact/history?view=summary&year=2026")).json();
    expect(summary.records).toHaveLength(8);
    const cards = await (await page.request.get("/api/impact/history?view=cards&limit=2")).json();
    expect(cards.records[0].activities).toEqual([]);
    expect(cards.records[0].impactResult.explanations).toBeUndefined();
    expect((await page.request.get("/api/impact/history?limit=101")).status()).toBe(400);
    const activities = await page.request.get("/api/org/activities?from=2026-06-15&to=2026-06-15&limit=1");
    expect(activities.ok(), await activities.text()).toBe(true);
    expect((await activities.json()).activities).toHaveLength(1);
    const activitySummary = await page.request.get("/api/org/activities?view=summary&from=2026-06-15&to=2026-06-15");
    expect(activitySummary.ok(), await activitySummary.text()).toBe(true);
    const grouped = await activitySummary.json();
    expect(grouped.topActivities).toHaveLength(1);
    expect(grouped.activities).toBeUndefined();
    const orgPage = await page.request.get("/api/org/activities?from=2026-06-15&to=2026-06-16&limit=1");
    const firstOrgPage = await orgPage.json();
    expect(firstOrgPage.nextCursor).toBeTruthy();
    const orgNext = await page.request.get(`/api/org/activities?from=2026-06-15&to=2026-06-16&limit=1&cursor=${encodeURIComponent(firstOrgPage.nextCursor)}`);
    expect(orgNext.ok(), await orgNext.text()).toBe(true);
    const secondOrgPage = await orgNext.json();
    expect(firstOrgPage.activities[0].occurredAt).toBe("2026-06-16");
    expect(secondOrgPage.activities[0].occurredAt).toBe("2026-06-15");
    expect(secondOrgPage.nextCursor).toBeNull();
    const countResponse = await page.request.get("/api/org/verifications/pending-count");
    expect(countResponse.ok(), await countResponse.text()).toBe(true);
    const initialCount = (await countResponse.json()).count;
    const pending = await page.request.get("/api/org/verifications/pending?limit=2");
    expect(pending.ok(), await pending.text()).toBe(true);
    const queue = await pending.json();
    expect(queue.pending).toHaveLength(2);
    const decision = await page.request.post("/api/org/verifications/decide", { data: {
      recordId: queue.pending[0].recordId, decision: "reject", reason: "Regression test",
    } });
    expect(decision.ok(), await decision.text()).toBe(true);
    const newCount = await (await page.request.get("/api/org/verifications/pending-count")).json();
    expect(newCount.count).toBe(initialCount - 1);
    const surveyId = await api.seedOrgSurvey(orgId);
    for (const path of ["/api/org/surveys", "/api/org/surveys/summary", `/api/org/surveys/${surveyId}/results`]) {
      const response = await page.request.get(path);
      expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
    }
    await api.seedOrgChallenge(orgId);
    await api.seedOrgChallenge(orgId, "Second challenge");
    for (const path of ["/api/challenges/org?limit=1", "/api/challenges/mine?limit=1", "/api/org/prompts"]) {
      const response = await page.request.get(path);
      expect(response.ok(), `${path}: ${await response.text()}`).toBe(true);
    }
    for (const path of ["/api/challenges/org", "/api/challenges/mine"]) {
      const first = await (await page.request.get(`${path}?limit=1`)).json();
      expect(first.nextCursor).toBeTruthy();
      const response = await page.request.get(`${path}?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`);
      expect(response.ok(), await response.text()).toBe(true);
      const next = await response.json();
      expect(next.challenges[0].id).not.toBe(first.challenges[0].id);
      expect(next.nextCursor).toBeNull();
    }
    await page.addInitScript(() => window.localStorage.setItem("mi_history_year", "2026"));
    await page.goto("/history");
    await expect(page.locator('[data-testid^="card-record-"]')).toHaveCount(8);
    const firstId = cards.records[0].id;
    const detailResponse = page.waitForResponse(r => r.url().includes(`/api/impact/history?recordId=${firstId}`));
    await page.getByTestId(`card-record-${firstId}`).locator("button").first().click();
    const detail = await (await detailResponse).json();
    expect(detail.records[0].activities.length).toBeGreaterThan(0);
    await expect(page.getByTestId(`button-edit-activities-${firstId}`)).toBeVisible();
  } finally {
    await api.resetUser(email);
    if (orgId) await api.deleteOrg(orgId);
    await api.dispose();
  }
});
