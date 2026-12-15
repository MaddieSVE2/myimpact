import { Router, type IRouter, type Response } from "express";
import {
  db,
  orgMembersTable,
  orgSurveysTable,
  orgSurveyResponsesTable,
  orgSurveyOptOutsTable,
  orgSurveyGroupsTable,
  orgGroupsTable,
  organisationsTable,
} from "@workspace/db";
import { and, eq, isNull, desc, asc, inArray, sql } from "drizzle-orm";
import { beforeCursor, encodeCursor, readPage } from "../lib/feedPage.js";
import { randomUUID } from "crypto";
import { authenticate, type AuthenticatedRequest } from "../middleware/authenticate.js";
import { viewedMembership } from "../lib/viewAsOrg.js";
import { getOrgSharingContext, REVOKED_ORG_MESSAGE } from "../lib/orgSharing.js";
import { AUDIENCE_ERROR, activeGroupIdsFor, parseAudience } from "../lib/orgGroups.js";

const router: IRouter = Router();

// ---------------------------------------------------------------------------
// Templates the manager can pick from
// ---------------------------------------------------------------------------

const TEMPLATES = {
  meaningfulness: {
    label: "Meaningfulness",
    question: "How meaningful was your last activity?",
    scaleLabels: ["Not at all", "A little", "Somewhat", "Quite a bit", "Very much"],
  },
  wellbeing: {
    label: "Wellbeing check-in",
    question: "How are you feeling about your volunteering this week?",
    scaleLabels: ["Struggling", "Low", "OK", "Good", "Great"],
  },
  custom: {
    label: "Custom question",
    question: "",
    scaleLabels: ["Not at all", "A little", "Somewhat", "Quite a bit", "Very much"],
  },
} as const;
type TemplateKey = keyof typeof TEMPLATES;

const SCALE_LABEL_MAX_LENGTH = 30;

/** Resolve the labels shown on the 1–5 buttons: stored custom labels, else template defaults. */
export function resolveScaleLabels(template: string, stored: unknown): string[] {
  if (
    Array.isArray(stored) &&
    stored.length === 5 &&
    stored.every(l => typeof l === "string" && l.trim().length > 0)
  ) {
    return stored.map(l => (l as string).trim().slice(0, SCALE_LABEL_MAX_LENGTH));
  }
  const t = (template in TEMPLATES ? template : "custom") as TemplateKey;
  return [...TEMPLATES[t].scaleLabels];
}

/**
 * Validate raw scaleLabels input. Returns:
 * - { ok: true, value } where value is the trimmed labels, or null when the
 *   labels match the template defaults (store NULL to keep tracking template wording)
 * - { ok: false, error } on validation failure
 */
function validateScaleLabels(
  raw: unknown,
  template: TemplateKey,
): { ok: true; value: string[] | null } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length !== 5 || !raw.every(l => typeof l === "string")) {
    return { ok: false, error: "scaleLabels must be an array of exactly 5 strings." };
  }
  const trimmed = raw.map(l => (l as string).trim());
  if (trimmed.some(l => l.length === 0)) {
    return { ok: false, error: "All five scale labels must be non-empty." };
  }
  if (trimmed.some(l => l.length > SCALE_LABEL_MAX_LENGTH)) {
    return { ok: false, error: `Scale labels must be ${SCALE_LABEL_MAX_LENGTH} characters or fewer.` };
  }
  const defaults = TEMPLATES[template].scaleLabels;
  return { ok: true, value: trimmed.some((l, i) => l !== defaults[i]) ? trimmed : null };
}

const SCHEDULES = ["one_off", "monthly", "quarterly"] as const;
type Schedule = (typeof SCHEDULES)[number];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function currentWindowKey(schedule: Schedule, now: Date = new Date()): string {
  if (schedule === "one_off") return "once";
  if (schedule === "monthly") {
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }
  // quarterly
  const quarter = Math.floor(now.getMonth() / 3) + 1;
  return `${now.getFullYear()}-Q${quarter}`;
}

function describeWindow(schedule: Schedule, key: string): string {
  if (schedule === "one_off") return "All time";
  if (schedule === "monthly") {
    const [y, m] = key.split("-");
    if (!y || !m) return key;
    const date = new Date(Number(y), Number(m) - 1, 1);
    return date.toLocaleDateString("en-GB", { month: "short", year: "numeric" });
  }
  return key.replace("-", " ");
}

type SurveyGroup = { id: string; name: string };

/** The groups each survey is for, by survey id. None = the whole organisation. */
export async function surveyGroups(surveyIds: string[]): Promise<Map<string, SurveyGroup[]>> {
  const bySurvey = new Map<string, SurveyGroup[]>();
  if (surveyIds.length === 0) return bySurvey;
  const rows = await db
    .select({ surveyId: orgSurveyGroupsTable.surveyId, id: orgGroupsTable.id, name: orgGroupsTable.name })
    .from(orgSurveyGroupsTable)
    .innerJoin(orgGroupsTable, eq(orgGroupsTable.id, orgSurveyGroupsTable.groupId))
    .where(inArray(orgSurveyGroupsTable.surveyId, surveyIds))
    .orderBy(asc(orgGroupsTable.name));
  for (const r of rows) bySurvey.set(r.surveyId, [...(bySurvey.get(r.surveyId) ?? []), { id: r.id, name: r.name }]);
  return bySurvey;
}

/** True when a survey is for everyone, or for a group in `myGroupIds`. */
export function surveyIsFor(groups: SurveyGroup[] | undefined, myGroupIds: string[]): boolean {
  return !groups || groups.some((g) => myGroupIds.includes(g.id));
}

async function requireMembership(req: AuthenticatedRequest, res: Response) {
  const userId = req.user!.id;
  const membership = viewedMembership(req) ?? await db.query.orgMembersTable.findFirst({
    where: and(eq(orgMembersTable.userId, userId), eq(orgMembersTable.status, "active")),
  });
  if (!membership) {
    res.status(404).json({ error: "You are not a member of any organisation." });
    return null;
  }
  return membership;
}

async function requireManager(req: AuthenticatedRequest, res: Response) {
  const m = await requireMembership(req, res);
  if (!m) return null;
  if (m.role !== "manager") {
    res.status(403).json({ error: "Only organisation managers can manage surveys." });
    return null;
  }
  const sharingCtx = await getOrgSharingContext(m.orgId);
  if (sharingCtx.revoked) {
    res.status(403).json({ error: REVOKED_ORG_MESSAGE });
    return null;
  }
  return m;
}

// Only numeric buckets leave PostgreSQL. No responder IDs or comments are read.
async function surveyBuckets(ids: string[]) {
  if (!ids.length) return [];
  return db.select({
    surveyId: orgSurveyResponsesTable.surveyId,
    windowKey: orgSurveyResponsesTable.windowKey,
    rating: orgSurveyResponsesTable.rating,
    count: sql<number>`count(*)`.mapWith(Number),
  }).from(orgSurveyResponsesTable)
    .where(inArray(orgSurveyResponsesTable.surveyId, ids))
    .groupBy(orgSurveyResponsesTable.surveyId, orgSurveyResponsesTable.windowKey, orgSurveyResponsesTable.rating);
}

export function summarizeSurvey(buckets: Awaited<ReturnType<typeof surveyBuckets>>, schedule: Schedule) {
  const windows = new Map<string, { sum: number; count: number; ratings: Map<number, number> }>();
  const ratings = new Map<number, number>();
  let sum = 0, total = 0;
  for (const b of buckets) {
    const w = windows.get(b.windowKey) ?? { sum: 0, count: 0, ratings: new Map() };
    w.sum += b.rating * b.count; w.count += b.count;
    w.ratings.set(b.rating, (w.ratings.get(b.rating) ?? 0) + b.count);
    windows.set(b.windowKey, w);
    ratings.set(b.rating, (ratings.get(b.rating) ?? 0) + b.count);
    sum += b.rating * b.count; total += b.count;
  }
  const distribution = (r: Map<number, number>) => [1, 2, 3, 4, 5].map(rating => ({ rating, count: r.get(rating) ?? 0 }));
  return {
    totals: { responses: total, average: total ? Math.round(sum / total * 100) / 100 : 0 },
    distribution: distribution(ratings),
    trend: [...windows].sort(([a], [b]) => a.localeCompare(b)).map(([windowKey, w]) => ({
      windowKey, label: describeWindow(schedule, windowKey), count: w.count,
      average: Math.round(w.sum / w.count * 100) / 100, distribution: distribution(w.ratings),
    })),
  };
}

router.get("/surveys/summary", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireManager(req, res);
  if (!m) return;
  const ctx = await getOrgSharingContext(m.orgId);
  if (!ctx.sections.pulseSummary) { res.status(403).json({ error: "Pulse survey results are disabled for this organisation." }); return; }
  const surveys = await db.select({ id: orgSurveysTable.id, schedule: orgSurveysTable.schedule,
    question: orgSurveysTable.question, createdAt: orgSurveysTable.createdAt,
  }).from(orgSurveysTable).where(and(eq(orgSurveysTable.orgId, m.orgId), isNull(orgSurveysTable.archivedAt)))
    .orderBy(desc(orgSurveysTable.createdAt));
  const buckets = await surveyBuckets(surveys.map(s => s.id));
  res.json({ surveys: surveys.map(s => ({
    id: s.id, question: s.question, createdAt: s.createdAt.toISOString(),
    ...summarizeSurvey(buckets.filter(b => b.surveyId === s.id), s.schedule as Schedule),
  })) });
});

// ---------------------------------------------------------------------------
// Manager: list templates
// ---------------------------------------------------------------------------

router.get("/surveys/templates", authenticate, async (_req: AuthenticatedRequest, res) => {
  res.json({
    templates: Object.entries(TEMPLATES).map(([key, t]) => ({
      key,
      label: t.label,
      question: t.question,
      scaleLabels: [...t.scaleLabels],
    })),
    schedules: SCHEDULES,
  });
});

// ---------------------------------------------------------------------------
// Manager: list surveys for org
// ---------------------------------------------------------------------------

router.get("/surveys", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireManager(req, res);
  if (!m) return;

  const surveys = await db.query.orgSurveysTable.findMany({
    where: eq(orgSurveysTable.orgId, m.orgId),
    orderBy: (t) => [desc(t.createdAt)],
  });

  // Compute latest-window average for each survey in a single query
  const latestAverageMap: Record<string, number | null> = {};
  if (surveys.length > 0) {
    const surveyIds = surveys.map(s => s.id);
    const buckets = await surveyBuckets(surveyIds);
    for (const s of surveys) {
      latestAverageMap[s.id] = summarizeSurvey(buckets.filter(b => b.surveyId === s.id), s.schedule as Schedule).trend.at(-1)?.average ?? null;
    }
  }

  const groupsBySurvey = await surveyGroups(surveys.map(s => s.id));
  res.json({
    surveys: surveys.map(s => ({
      id: s.id,
      template: s.template,
      question: s.question,
      schedule: s.schedule,
      anonymous: s.anonymous,
      groups: groupsBySurvey.get(s.id) ?? [],
      createdAt: s.createdAt.toISOString(),
      archivedAt: s.archivedAt ? s.archivedAt.toISOString() : null,
      scaleLabels: resolveScaleLabels(s.template, s.scaleLabels),
      latestAverage: latestAverageMap[s.id] ?? null,
    })),
  });
});

// ---------------------------------------------------------------------------
// Manager: create survey
// ---------------------------------------------------------------------------

router.post("/surveys", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireManager(req, res);
  if (!m) return;

  const body = (req.body ?? {}) as Record<string, unknown>;
  const templateRaw = typeof body.template === "string" ? body.template : "";
  if (!(templateRaw in TEMPLATES)) {
    res.status(400).json({ error: `template must be one of: ${Object.keys(TEMPLATES).join(", ")}.` });
    return;
  }
  const template = templateRaw as TemplateKey;

  let question: string = TEMPLATES[template].question;
  if (template === "custom") {
    if (typeof body.question !== "string" || !body.question.trim()) {
      res.status(400).json({ error: "Custom surveys require a question." });
      return;
    }
    question = body.question.trim().slice(0, 200);
  } else if (typeof body.question === "string" && body.question.trim()) {
    question = body.question.trim().slice(0, 200);
  }

  const scheduleRaw = typeof body.schedule === "string" ? body.schedule : "";
  if (!SCHEDULES.includes(scheduleRaw as Schedule)) {
    res.status(400).json({ error: `schedule must be one of: ${SCHEDULES.join(", ")}.` });
    return;
  }
  const schedule = scheduleRaw as Schedule;

  const anonymous = body.anonymous === false ? false : true;

  // Optional custom labels for the 1–5 scale. When provided, must be exactly
  // five non-empty short strings. Omitted/undefined = use template defaults.
  let scaleLabels: string[] | null = null;
  if (body.scaleLabels !== undefined && body.scaleLabels !== null) {
    const validated = validateScaleLabels(body.scaleLabels, template);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }
    // Store only if they differ from the template defaults, so default-label
    // surveys keep tracking template wording.
    scaleLabels = validated.value;
  }

  // Optional groups the survey is for; none = the whole organisation.
  const groupIds = await parseAudience(m.orgId, body.groupIds);
  if (!groupIds) {
    res.status(400).json({ error: AUDIENCE_ERROR });
    return;
  }

  const id = randomUUID();
  await db.insert(orgSurveysTable).values({
    id,
    orgId: m.orgId,
    template,
    question,
    schedule,
    anonymous,
    scaleLabels,
    createdBy: req.user!.id,
  });
  if (groupIds.length > 0) {
    await db.insert(orgSurveyGroupsTable).values(groupIds.map(groupId => ({ surveyId: id, groupId })));
  }

  res.status(201).json({
    id,
    template,
    question,
    schedule,
    anonymous,
    groups: (await surveyGroups([id])).get(id) ?? [],
    scaleLabels: resolveScaleLabels(template, scaleLabels),
    createdAt: new Date().toISOString(),
    archivedAt: null,
  });
});

// ---------------------------------------------------------------------------
// Manager: archive (soft-delete) a survey
// ---------------------------------------------------------------------------

router.post("/surveys/:id/archive", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireManager(req, res);
  if (!m) return;
  const id = req.params.id as string;

  const existing = await db.query.orgSurveysTable.findFirst({
    where: and(eq(orgSurveysTable.id, id), eq(orgSurveysTable.orgId, m.orgId)),
  });
  if (!existing) {
    res.status(404).json({ error: "Survey not found." });
    return;
  }
  if (existing.archivedAt) {
    res.json({ ok: true, alreadyArchived: true });
    return;
  }
  await db.update(orgSurveysTable)
    .set({ archivedAt: new Date() })
    .where(eq(orgSurveysTable.id, id));
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Manager: edit scale labels on an existing (non-archived) survey
// ---------------------------------------------------------------------------

router.patch("/surveys/:id", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireManager(req, res);
  if (!m) return;
  const id = req.params.id as string;

  const existing = await db.query.orgSurveysTable.findFirst({
    where: and(eq(orgSurveysTable.id, id), eq(orgSurveysTable.orgId, m.orgId)),
  });
  if (!existing) {
    res.status(404).json({ error: "Survey not found." });
    return;
  }
  if (existing.archivedAt) {
    res.status(400).json({ error: "Archived surveys can't be edited." });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.scaleLabels === undefined && body.question === undefined) {
    res.status(400).json({ error: "Provide scaleLabels and/or question to update." });
    return;
  }

  const template = (existing.template in TEMPLATES ? existing.template : "custom") as TemplateKey;

  const updates: { scaleLabels?: string[] | null; question?: string } = {};

  let newScaleLabels: string[] | null = existing.scaleLabels as string[] | null;
  if (body.scaleLabels !== undefined) {
    const validated = validateScaleLabels(body.scaleLabels, template);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }
    updates.scaleLabels = validated.value;
    newScaleLabels = validated.value;
  }

  let newQuestion = existing.question;
  if (body.question !== undefined) {
    if (typeof body.question !== "string" || !body.question.trim()) {
      res.status(400).json({ error: "Question can't be empty." });
      return;
    }
    updates.question = body.question.trim().slice(0, 200);
    newQuestion = updates.question;
  }

  await db.update(orgSurveysTable)
    .set(updates)
    .where(and(
      eq(orgSurveysTable.id, id),
      eq(orgSurveysTable.orgId, m.orgId),
      isNull(orgSurveysTable.archivedAt),
    ));

  res.json({
    id: existing.id,
    template: existing.template,
    question: newQuestion,
    schedule: existing.schedule,
    anonymous: existing.anonymous,
    scaleLabels: resolveScaleLabels(existing.template, newScaleLabels),
    createdAt: existing.createdAt.toISOString(),
    archivedAt: null,
  });
});

// ---------------------------------------------------------------------------
// Manager: aggregated results for a survey
// ---------------------------------------------------------------------------

router.get("/surveys/:id/results", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireManager(req, res);
  if (!m) return;

  // Server-side dashboard-section gating: pulse results are hidden when the
  // super-admin has disabled the pulse summary section for this org.
  const sharingCtx = await getOrgSharingContext(m.orgId);
  if (sharingCtx.revoked) {
    res.status(403).json({ error: REVOKED_ORG_MESSAGE });
    return;
  }
  if (!sharingCtx.sections.pulseSummary) {
    res.status(403).json({ error: "Pulse survey results are disabled for this organisation." });
    return;
  }
  const id = req.params.id as string;

  const survey = await db.query.orgSurveysTable.findFirst({
    where: and(eq(orgSurveysTable.id, id), eq(orgSurveysTable.orgId, m.orgId)),
  });
  if (!survey) {
    res.status(404).json({ error: "Survey not found." });
    return;
  }

  const summary = summarizeSurvey(await surveyBuckets([id]), survey.schedule as Schedule);

  // Comments. If anonymous, suppress completely beyond the comment text and date.
  // Minimum 5 responses in a given window before showing any comments from it,
  // to make re-identification harder for small groups.
  const COMMENT_PRIVACY_THRESHOLD = 5;
  const eligibleWindows = new Set(
    summary.trend.filter(w => w.count >= COMMENT_PRIVACY_THRESHOLD).map(w => w.windowKey),
  );
  const page = readPage(req.query);
  const commentRows = await db.select({
    id: orgSurveyResponsesTable.id, comment: orgSurveyResponsesTable.comment,
    windowKey: orgSurveyResponsesTable.windowKey, createdAt: orgSurveyResponsesTable.createdAt,
    pageDate: sql<string>`${orgSurveyResponsesTable.createdAt}::text`,
  }).from(orgSurveyResponsesTable).where(and(
    eq(orgSurveyResponsesTable.surveyId, id),
    sql`length(trim(${orgSurveyResponsesTable.comment})) > 0`,
    survey.anonymous ? (eligibleWindows.size ? inArray(orgSurveyResponsesTable.windowKey, [...eligibleWindows]) : sql`false`) : undefined,
    beforeCursor([sql`${orgSurveyResponsesTable.createdAt}`, sql`${orgSurveyResponsesTable.id}`], page.cursor),
  )).orderBy(desc(orgSurveyResponsesTable.createdAt), desc(orgSurveyResponsesTable.id)).limit(page.limit + 1);
  const lastComment = commentRows[page.limit - 1];
  const comments = commentRows.slice(0, page.limit).map(r => ({
      id: r.id,
      comment: r.comment!.slice(0, 500),
      windowKey: r.windowKey,
      windowLabel: describeWindow(survey.schedule as Schedule, r.windowKey),
      createdAt: r.createdAt.toISOString(),
    }));

  res.json({
    survey: {
      id: survey.id,
      template: survey.template,
      question: survey.question,
      schedule: survey.schedule,
      anonymous: survey.anonymous,
      groups: (await surveyGroups([survey.id])).get(survey.id) ?? [],
      scaleLabels: resolveScaleLabels(survey.template, survey.scaleLabels),
      createdAt: survey.createdAt.toISOString(),
      archivedAt: survey.archivedAt ? survey.archivedAt.toISOString() : null,
    },
    ...summary,
    comments,
    nextCommentsCursor: commentRows.length > page.limit && lastComment ? encodeCursor([lastComment.pageDate, String(lastComment.id)]) : null,
    commentPrivacyThreshold: COMMENT_PRIVACY_THRESHOLD,
  });
});

// ---------------------------------------------------------------------------
// Member: list surveys currently active for me
// ---------------------------------------------------------------------------

router.get("/surveys/active", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireMembership(req, res);
  if (!m) return;

  // Opt-out short-circuit
  const optOut = await db.query.orgSurveyOptOutsTable.findFirst({
    where: and(
      eq(orgSurveyOptOutsTable.orgId, m.orgId),
      eq(orgSurveyOptOutsTable.userId, req.user!.id),
    ),
  });
  if (optOut) {
    res.json({ surveys: [], optedOut: true });
    return;
  }

  const surveys = await db.query.orgSurveysTable.findMany({
    where: and(
      eq(orgSurveysTable.orgId, m.orgId),
      isNull(orgSurveysTable.archivedAt),
    ),
    orderBy: (t) => [desc(t.createdAt)],
  });

  // Surveys for chosen groups go to those groups' members only.
  const [groupsBySurvey, myGroupIds] = await Promise.all([
    surveyGroups(surveys.map(s => s.id)),
    activeGroupIdsFor(req.user!.id),
  ]);
  const forMe = surveys.filter(s => surveyIsFor(groupsBySurvey.get(s.id), myGroupIds));
  if (forMe.length === 0) {
    res.json({ surveys: [], optedOut: false });
    return;
  }

  // Find responses by this user for the current windows
  const surveyWithWindow = forMe.map(s => ({
    survey: s,
    windowKey: currentWindowKey(s.schedule as Schedule),
  }));

  const responses = await db.query.orgSurveyResponsesTable.findMany({
    where: eq(orgSurveyResponsesTable.userId, req.user!.id),
  });
  const respondedSet = new Set(
    responses.map(r => `${r.surveyId}::${r.windowKey}`),
  );

  const active = surveyWithWindow
    .filter(({ survey, windowKey }) => !respondedSet.has(`${survey.id}::${windowKey}`))
    .map(({ survey, windowKey }) => ({
      id: survey.id,
      question: survey.question,
      template: survey.template,
      schedule: survey.schedule,
      anonymous: survey.anonymous,
      scaleLabels: resolveScaleLabels(survey.template, survey.scaleLabels),
      windowKey,
    }));

  res.json({ surveys: active, optedOut: false });
});

// ---------------------------------------------------------------------------
// Member: respond to a survey
// ---------------------------------------------------------------------------

router.post("/surveys/:id/respond", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireMembership(req, res);
  if (!m) return;
  const id = req.params.id as string;

  // Block if opted out
  const optOut = await db.query.orgSurveyOptOutsTable.findFirst({
    where: and(
      eq(orgSurveyOptOutsTable.orgId, m.orgId),
      eq(orgSurveyOptOutsTable.userId, req.user!.id),
    ),
  });
  if (optOut) {
    res.status(403).json({ error: "You have opted out of surveys for this organisation." });
    return;
  }

  const survey = await db.query.orgSurveysTable.findFirst({
    where: and(
      eq(orgSurveysTable.id, id),
      eq(orgSurveysTable.orgId, m.orgId),
      isNull(orgSurveysTable.archivedAt),
    ),
  });
  if (!survey || !surveyIsFor((await surveyGroups([survey.id])).get(survey.id), await activeGroupIdsFor(req.user!.id))) {
    res.status(404).json({ error: "Survey not found or no longer active." });
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const ratingRaw = typeof body.rating === "number" ? body.rating : Number(body.rating);
  if (!Number.isInteger(ratingRaw) || ratingRaw < 1 || ratingRaw > 5) {
    res.status(400).json({ error: "rating must be an integer between 1 and 5." });
    return;
  }

  let comment: string | null = null;
  if (typeof body.comment === "string" && body.comment.trim()) {
    comment = body.comment.trim().slice(0, 500);
  }

  const windowKey = currentWindowKey(survey.schedule as Schedule);

  // Try insert; if user already responded for this window, return 409.
  try {
    await db.insert(orgSurveyResponsesTable).values({
      id: randomUUID(),
      surveyId: survey.id,
      userId: req.user!.id,
      windowKey,
      rating: ratingRaw,
      comment,
    });
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === "23505") {
      res.status(409).json({ error: "You've already responded to this survey for the current period." });
      return;
    }
    throw err;
  }

  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Member: opt-out preference
// ---------------------------------------------------------------------------

router.get("/surveys/opt-out", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireMembership(req, res);
  if (!m) return;

  const org = await db.query.organisationsTable.findFirst({
    where: eq(organisationsTable.id, m.orgId),
  });

  const optOut = await db.query.orgSurveyOptOutsTable.findFirst({
    where: and(
      eq(orgSurveyOptOutsTable.orgId, m.orgId),
      eq(orgSurveyOptOutsTable.userId, req.user!.id),
    ),
  });

  res.json({
    orgId: m.orgId,
    orgName: org?.name ?? null,
    optedOut: !!optOut,
  });
});

router.post("/surveys/opt-out", authenticate, async (req: AuthenticatedRequest, res) => {
  const m = await requireMembership(req, res);
  if (!m) return;

  const optedOut = req.body?.optedOut === true;

  if (optedOut) {
    // Insert if not already present
    const existing = await db.query.orgSurveyOptOutsTable.findFirst({
      where: and(
        eq(orgSurveyOptOutsTable.orgId, m.orgId),
        eq(orgSurveyOptOutsTable.userId, req.user!.id),
      ),
    });
    if (!existing) {
      await db.insert(orgSurveyOptOutsTable).values({
        orgId: m.orgId,
        userId: req.user!.id,
      });
    }
  } else {
    await db.delete(orgSurveyOptOutsTable).where(
      and(
        eq(orgSurveyOptOutsTable.orgId, m.orgId),
        eq(orgSurveyOptOutsTable.userId, req.user!.id),
      ),
    );
  }

  res.json({ optedOut });
});

export default router;
