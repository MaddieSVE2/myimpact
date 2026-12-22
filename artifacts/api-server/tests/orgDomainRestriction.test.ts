import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";

// ── Hoisted mock state shared across vi.mock factories and tests ─────────────
const state = vi.hoisted(() => ({
  // Authenticate middleware behaviour.
  authUser: null as { id: string; email: string } | null,
  // Queue of db.query.orgMembersTable.findFirst() results — the join route
  // calls it twice (existing membership in this org, then any membership in
  // another org) and the settings route calls it once.
  membershipQueue: [] as Array<Record<string, unknown> | null>,
  // db.query.orgDeactivatedMembersTable.findFirst() result.
  deactivated: null as Record<string, unknown> | null,
  // db.query.organisationsTable.findFirst() result (the org being joined).
  organisation: null as Record<string, unknown> | null,
  // db.query.orgRegistrationsTable.findFirst() result.
  registration: null as Record<string, unknown> | null,
  // db.query.orgGroupsTable.findFirst() result (the group an invite link names).
  group: null as Record<string, unknown> | null,
  // Records inserted via db.insert(table).values(...).
  inserts: [] as Array<{ table: string; values: unknown }>,
  // Recorded db.update(table).set(values) calls.
  updates: [] as Array<{ table: string; values: unknown }>,
  // Rows returned from db.update(...).returning().
  updateReturning: [] as unknown[],
  // Queue of canned select() results.
  selectQueue: [] as unknown[][],
}));

// ── @workspace/db mock ───────────────────────────────────────────────────────
vi.mock("@workspace/db", () => {
  const tableTag = (name: string) => ({ __tableName: name });

  function builderFor(rows: () => unknown[]) {
    const b: Record<string, unknown> = {};
    const chain = () => b;
    b.from = chain;
    b.innerJoin = chain;
    b.where = chain;
    b.orderBy = chain;
    b.limit = chain;
    b.groupBy = chain;
    b.then = (resolve: (v: unknown[]) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(rows()).then(resolve, reject);
    b.catch = (reject: (e: unknown) => unknown) => Promise.resolve(rows()).catch(reject);
    b.finally = (cb: () => void) => Promise.resolve(rows()).finally(cb);
    return b;
  }

  const db: Record<string, unknown> = {
    query: {
      orgMembersTable: {
        findFirst: vi.fn(async () => state.membershipQueue.shift() ?? null),
      },
      orgDeactivatedMembersTable: {
        findFirst: vi.fn(async () => state.deactivated),
      },
      organisationsTable: {
        findFirst: vi.fn(async () => state.organisation),
      },
      orgRegistrationsTable: {
        findFirst: vi.fn(async () => state.registration),
      },
      orgGroupsTable: {
        findFirst: vi.fn(async () => state.group),
      },
      impactRecordsTable: {
        findFirst: vi.fn(async () => null),
      },
    },
    insert: (table: { __tableName: string }) => ({
      values(vals: unknown) {
        state.inserts.push({ table: table.__tableName, values: vals });
        return {
          returning: async () => [{ id: 1 }],
          onConflictDoUpdate: () => Promise.resolve(undefined),
          onConflictDoNothing: () => Promise.resolve(undefined),
          then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve(undefined).then(resolve, reject),
          catch: (reject: (e: unknown) => unknown) => Promise.resolve(undefined).catch(reject),
          finally: (cb: () => void) => Promise.resolve(undefined).finally(cb),
        };
      },
    }),
    select: (_cols?: unknown) => builderFor(() => state.selectQueue.shift() ?? []),
    selectDistinct: (_cols?: unknown) => builderFor(() => state.selectQueue.shift() ?? []),
    update: (table: { __tableName: string }) => ({
      set: (values: unknown) => {
        state.updates.push({ table: table.__tableName, values });
        return {
          where: () => ({
            returning: async () => state.updateReturning,
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
              Promise.resolve(undefined).then(resolve, reject),
          }),
        };
      },
    }),
    delete: (_table: { __tableName: string }) => ({
      where: () => Promise.resolve(undefined),
    }),
    execute: async () => undefined,
    transaction: async (cb: (tx: unknown) => unknown): Promise<unknown> => cb(db),
  };

  return {
    db,
    organisationsTable: tableTag("organisations"),
    orgMembersTable: tableTag("org_members"),
    orgDeactivatedMembersTable: tableTag("org_deactivated_members"),
    impactRecordsTable: tableTag("impact_records"),
    orgRegistrationsTable: tableTag("org_registrations"),
    orgMatchRatesTable: tableTag("org_match_rates"),
    orgShareLinksTable: tableTag("org_share_links"),
    orgSsoConfigsTable: tableTag("org_sso_configs"),
    recordVerificationsTable: tableTag("record_verifications"),
    orgAuditLogTable: tableTag("org_audit_log"),
    usersTable: tableTag("users"),
    orgApiKeysTable: tableTag("org_api_keys"),
    userProfilesTable: tableTag("user_profiles"),
    attachmentsTable: tableTag("attachments"),
    orgInvitesTable: tableTag("org_invites"),
    orgMemberConsentsTable: tableTag("org_member_consents"),
    orgMigrationsTable: tableTag("org_migrations"),
    orgMigratedActivitiesTable: tableTag("org_migrated_activities"),
    orgGroupsTable: tableTag("org_groups"),
    orgGroupMembersTable: tableTag("org_group_members"),
    orgPendingGroupMembersTable: tableTag("org_pending_group_members"),
    recurringTemplatesTable: tableTag("recurring_templates"),
    challengesTable: tableTag("challenges"),
    challengeGroupsTable: tableTag("challenge_groups"),
    challengeParticipantsTable: tableTag("challenge_participants"),
  };
});

// ── Authenticate middleware: read user from hoisted state ───────────────────
vi.mock("../src/middleware/authenticate.js", () => ({
  authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!state.authUser) {
      res.status(401).json({ error: "Not authenticated" });
      return;
    }
    (req as express.Request & { user?: { id: string; email: string } }).user = state.authUser;
    next();
  },
}));

// ── Stub out heavy / unrelated modules pulled in at org.ts load time ────────
vi.mock("../src/lib/resend.js", () => ({
  getUncachableResendClient: vi.fn(async () => ({
    client: { emails: { send: vi.fn(async () => ({ id: "stub" })) } },
    fromEmail: "test@example.com",
  })),
}));
vi.mock("@react-pdf/renderer", () => ({ renderToBuffer: vi.fn(async () => Buffer.from("")) }));
vi.mock("../src/lib/orgPdf.js", () => ({ buildOrgDocument: vi.fn(() => null) }));
vi.mock("../src/lib/rateLimiter.js", () => ({
  createRateLimiter: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock("../src/lib/orgMatch.js", () => ({ computeMatchesForRecords: vi.fn(() => []) }));
vi.mock("../src/lib/webhookDispatcher.js", () => ({
  enqueueOrgEvent: vi.fn(async () => undefined),
}));
vi.mock("../src/lib/analytics.js", () => ({
  trackServerEvent: vi.fn(),
  ANALYTICS_EVENTS: [],
}));
vi.mock("../src/lib/featureFlags.js", () => ({
  featureCap: vi.fn(async () => Number.POSITIVE_INFINITY),
}));
vi.mock("../src/lib/oidc.js", () => ({
  configuredProviders: () => [],
  isProviderConfigured: () => false,
  normalizeDomain: (d: string) => d,
}));
vi.mock("../src/lib/attachmentCleanup.js", () => ({
  deleteAttachmentsForRecord: vi.fn(async () => 0),
}));
vi.mock("../src/lib/objectStorage.js", () => ({
  generateOrgLogoKey: () => "stub",
  getUploadURL: vi.fn(async () => "https://stub"),
  getDownloadURL: vi.fn(async () => "https://stub"),
  deleteAttachment: vi.fn(async () => undefined),
  getObjectMetadata: vi.fn(async () => null),
  readObjectBuffer: vi.fn(async () => null),
}));

// Now we can safely import the router.
const { default: orgRouter } = await import("../src/routes/org.js");

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/org", orgRouter);
  return app;
}

const baseOrg = {
  id: "org-1",
  name: "Acme Volunteers",
  type: "charity",
  inviteCode: "ACME1234",
  revokedAt: null,
  contactEmail: "owner@acme.org",
  dataSharingMode: "explicit_submission",
  allowedDomain: null as string | null,
};

const fullOrgRow = {
  ...baseOrg,
  aiSidekickEnabled: true,
  challengeLeaderboardEnabled: false,
  sroiCostPerVolunteer: null,
  sroiCostRecruitment: null,
  sroiCostOnboarding: null,
  sroiCostSupport: null,
  sroiCostAdmin: null,
  summaryYearStart: "01-01",
  autoVerifyActivities: false,
  autoApproveMembers: false,
  evidencePolicy: "optional",
};

beforeEach(() => {
  state.authUser = null;
  state.membershipQueue.length = 0;
  state.deactivated = null;
  state.organisation = null;
  state.registration = null;
  state.group = null;
  state.inserts.length = 0;
  state.updates.length = 0;
  state.updateReturning = [];
  state.selectQueue.length = 0;
});

describe("POST /api/org/validate-invite — direct invite links", () => {
  it("resolves an invite code to its organisation when the link does not include an org id", async () => {
    state.authUser = { id: "new-user", email: "new@example.com" };
    state.organisation = baseOrg;
    state.membershipQueue.push(null);

    const res = await request(makeApp())
      .post("/api/org/validate-invite")
      .send({ inviteCode: "acme1234" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      orgId: "org-1",
      orgName: "Acme Volunteers",
    });
  });
});

describe("PATCH /api/org/my/settings — allowedDomain", () => {
  function asManager() {
    state.authUser = { id: "mgr-1", email: "owner@acme.org" };
    state.membershipQueue.push({ orgId: "org-1", userId: "mgr-1", role: "manager", status: "active" });
  }

  it("normalizes '@Acme.ORG' to 'acme.org' before storing", async () => {
    asManager();
    state.updateReturning = [{ ...fullOrgRow, allowedDomain: "acme.org" }];
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: "@Acme.ORG" });
    expect(res.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    expect((state.updates[0].values as { allowedDomain?: string }).allowedDomain).toBe("acme.org");
    expect(res.body.org.allowedDomain).toBe("acme.org");
  });

  it("trims surrounding whitespace during normalization", async () => {
    asManager();
    state.updateReturning = [{ ...fullOrgRow, allowedDomain: "acme.org" }];
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: "  acme.org  " });
    expect(res.status).toBe(200);
    expect((state.updates[0].values as { allowedDomain?: string }).allowedDomain).toBe("acme.org");
  });

  it("clears the restriction when allowedDomain is null", async () => {
    asManager();
    state.updateReturning = [{ ...fullOrgRow, allowedDomain: null }];
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: null });
    expect(res.status).toBe(200);
    expect((state.updates[0].values as { allowedDomain?: string | null }).allowedDomain).toBeNull();
    expect(res.body.org.allowedDomain).toBeNull();
  });

  it("clears the restriction when allowedDomain is an empty string", async () => {
    asManager();
    state.updateReturning = [{ ...fullOrgRow, allowedDomain: null }];
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: "" });
    expect(res.status).toBe(200);
    expect((state.updates[0].values as { allowedDomain?: string | null }).allowedDomain).toBeNull();
  });

  it.each(["not a domain", "acme", "acme..org", "-acme.org", "acme.org-", "acme .org"])(
    "rejects invalid domain %j with 400 and writes nothing",
    async (bad) => {
      asManager();
      const res = await request(makeApp())
        .patch("/api/org/my/settings")
        .send({ allowedDomain: bad });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/valid domain/i);
      expect(state.updates).toHaveLength(0);
    },
  );

  it("stores several domains, however they were separated", async () => {
    asManager();
    state.updateReturning = [{ ...fullOrgRow, allowedDomain: "student.loucoll.ac.uk, socialvalueengine.com" }];
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: "student.loucoll.ac.uk; @SocialValueEngine.com,student.loucoll.ac.uk" });
    expect(res.status).toBe(200);
    expect((state.updates[0].values as { allowedDomain?: string }).allowedDomain).toBe("student.loucoll.ac.uk, socialvalueengine.com");
    expect(res.body.org.allowedDomains).toEqual(["student.loucoll.ac.uk", "socialvalueengine.com"]);
  });

  it("names the entry that isn't a domain, without internal field names", async () => {
    asManager();
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: "acme.org, acme" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("\"acme\" isn't a valid domain. Enter domains like organisation.org, separated by commas.");
    expect(state.updates).toHaveLength(0);
  });

  it("rejects more than 10 domains", async () => {
    asManager();
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: Array.from({ length: 11 }, (_, i) => `d${i}.org`).join(", ") });
    expect(res.status).toBe(400);
    expect(state.updates).toHaveLength(0);
  });

  it("rejects non-string, non-null allowedDomain with 400", async () => {
    asManager();
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: 42 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/domain string or null/i);
    expect(state.updates).toHaveLength(0);
  });

  it("rejects non-managers with 403", async () => {
    state.authUser = { id: "member-1", email: "someone@acme.org" };
    state.membershipQueue.push({ orgId: "org-1", userId: "member-1", role: "member", status: "active" });
    const res = await request(makeApp())
      .patch("/api/org/my/settings")
      .send({ allowedDomain: "acme.org" });
    expect(res.status).toBe(403);
    expect(state.updates).toHaveLength(0);
  });
});

describe("POST /api/org/join — new member approval", () => {
  const joinBody = { inviteCode: "ACME1234", orgId: "org-1" };

  async function join(organisation: Record<string, unknown>, email = "volunteer@anywhere.net") {
    state.authUser = { id: "user-1", email };
    state.organisation = organisation;
    state.membershipQueue.push(null, null);
    return request(makeApp()).post("/api/org/join").send(joinBody);
  }

  it("leaves a new member pending by default", async () => {
    const res = await join({ ...baseOrg, autoApproveMembers: false });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("pending");
    expect(state.inserts.find((i) => i.table === "org_members")?.values).toMatchObject({ role: "member", status: "pending" });
  });

  it("stops someone a manager deactivated from rejoining, even with auto-approval on", async () => {
    state.deactivated = { userId: "user-1" };
    const res = await join({ ...baseOrg, autoApproveMembers: true });
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/deactivated/);
    expect(state.inserts.find((i) => i.table === "org_members")).toBeUndefined();
  });

  it("makes a new member active straight away when the org auto-approves", async () => {
    const res = await join({ ...baseOrg, autoApproveMembers: true });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("active");
    expect(state.inserts.find((i) => i.table === "org_members")?.values).toMatchObject({ role: "member", status: "active" });
  });

  it("still enforces allowedDomain when the org auto-approves", async () => {
    state.authUser = { id: "user-1", email: "intruder@evil.com" };
    state.organisation = { ...baseOrg, autoApproveMembers: true, allowedDomain: "acme.org" };
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(403);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(0);
  });
});

describe("Invite links for a group", () => {
  const football = { id: "group-1", name: "Football club" };
  const joinBody = { inviteCode: "ACME1234", orgId: "org-1", groupId: "group-1" };
  const insertsInto = (table: string) => state.inserts.filter((i) => i.table === table);

  async function join(autoApproveMembers: boolean, body: Record<string, unknown> = joinBody) {
    state.authUser = { id: "user-1", email: "Volunteer@Anywhere.net" };
    state.organisation = { ...baseOrg, autoApproveMembers };
    state.membershipQueue.push(null, null);
    return request(makeApp()).post("/api/org/join").send(body);
  }

  it("tells the join screen which group the link is for", async () => {
    state.authUser = { id: "new-user", email: "new@example.com" };
    state.organisation = baseOrg;
    state.group = football;
    state.membershipQueue.push(null);
    const res = await request(makeApp()).post("/api/org/validate-invite").send({ inviteCode: "ACME1234", groupId: "group-1" });
    expect(res.status).toBe(200);
    expect(res.body.group).toEqual(football);
  });

  it("names no group for a link without one, or one whose group can't be used", async () => {
    state.authUser = { id: "new-user", email: "new@example.com" };
    state.organisation = baseOrg;
    state.membershipQueue.push(null, null);
    const plain = await request(makeApp()).post("/api/org/validate-invite").send({ inviteCode: "ACME1234" });
    expect(plain.body.group).toBeNull();
    // Archived, or another organisation's: the lookup finds nothing.
    const stale = await request(makeApp()).post("/api/org/validate-invite").send({ inviteCode: "ACME1234", groupId: "gone" });
    expect(stale.status).toBe(200);
    expect(stale.body.group).toBeNull();
  });

  it("puts someone who is active straight away in the group", async () => {
    state.group = football;
    const res = await join(true);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "active", group: football });
    expect(insertsInto("org_group_members").map((i) => i.values)).toEqual([[{ groupId: "group-1", userId: "user-1", role: "member" }]]);
    expect(insertsInto("org_pending_group_members")).toHaveLength(0);
  });

  it("saves the place for someone waiting for approval", async () => {
    state.group = football;
    const res = await join(false);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "pending", group: football });
    expect(insertsInto("org_group_members")).toHaveLength(0);
    expect(insertsInto("org_pending_group_members").map((i) => i.values)).toEqual([
      { orgId: "org-1", email: "volunteer@anywhere.net", groupId: "group-1", role: "member" },
    ]);
  });

  it("still joins the organisation when the link's group can't be used", async () => {
    const res = await join(true, { ...joinBody, groupId: "gone" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "active", group: null });
    expect(insertsInto("org_members")).toHaveLength(1);
    expect(insertsInto("org_group_members")).toHaveLength(0);
  });

  it("ignores a group id that isn't text", async () => {
    state.group = football;
    const res = await join(true, { ...joinBody, groupId: { id: "group-1" } });
    expect(res.status).toBe(200);
    expect(res.body.group).toBeNull();
    expect(insertsInto("org_group_members")).toHaveLength(0);
  });
});

describe("PATCH /api/org/my/settings — autoApproveMembers", () => {
  function asManager() {
    state.authUser = { id: "mgr-1", email: "owner@acme.org" };
    state.membershipQueue.push({ orgId: "org-1", userId: "mgr-1", role: "manager", status: "active" });
  }

  it("stores the setting and returns it", async () => {
    asManager();
    state.updateReturning = [{ ...fullOrgRow, autoApproveMembers: true }];
    const res = await request(makeApp()).patch("/api/org/my/settings").send({ autoApproveMembers: true });
    expect(res.status).toBe(200);
    expect((state.updates[0].values as { autoApproveMembers?: boolean }).autoApproveMembers).toBe(true);
    expect(res.body.org.autoApproveMembers).toBe(true);
  });

  it("rejects a non-boolean value with 400", async () => {
    asManager();
    const res = await request(makeApp()).patch("/api/org/my/settings").send({ autoApproveMembers: "yes" });
    expect(res.status).toBe(400);
    expect(state.updates).toHaveLength(0);
  });

  it("rejects non-managers with 403", async () => {
    state.authUser = { id: "user-1", email: "volunteer@anywhere.net" };
    state.membershipQueue.push({ orgId: "org-1", userId: "user-1", role: "member", status: "active" });
    const res = await request(makeApp()).patch("/api/org/my/settings").send({ autoApproveMembers: true });
    expect(res.status).toBe(403);
    expect(state.updates).toHaveLength(0);
  });
});

describe("POST /api/org/join — allowedDomain enforcement", () => {
  const joinBody = { inviteCode: "ACME1234", orgId: "org-1" };

  it("rejects an email whose domain does not match with 403 and does not create a membership", async () => {
    state.authUser = { id: "user-1", email: "intruder@evil.com" };
    state.organisation = { ...baseOrg, allowedDomain: "acme.org" };
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/@acme\.org/i);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(0);
  });

  it("rejects a lookalike subdomain (e.g. acme.org.evil.com) with 403", async () => {
    state.authUser = { id: "user-1", email: "sneaky@acme.org.evil.com" };
    state.organisation = { ...baseOrg, allowedDomain: "acme.org" };
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(403);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(0);
  });

  it("accepts a matching email, comparing domains case-insensitively", async () => {
    state.authUser = { id: "user-1", email: "Volunteer@ACME.org" };
    state.organisation = { ...baseOrg, allowedDomain: "acme.org" };
    // existing-membership check, then other-org membership check.
    state.membershipQueue.push(null, null);
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const memberInserts = state.inserts.filter((i) => i.table === "org_members");
    expect(memberInserts).toHaveLength(1);
    expect(memberInserts[0].values).toMatchObject({ orgId: "org-1", userId: "user-1", role: "member" });
  });

  it("still enforces the check when allowedDomain was stored with mixed case", async () => {
    state.authUser = { id: "user-1", email: "intruder@evil.com" };
    state.organisation = { ...baseOrg, allowedDomain: "Acme.Org" };
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(403);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(0);
  });

  it("allows any email domain when the org has no allowedDomain", async () => {
    state.authUser = { id: "user-1", email: "anyone@anywhere.net" };
    state.organisation = { ...baseOrg, allowedDomain: null };
    state.membershipQueue.push(null, null);
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(200);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(1);
  });

  it("accepts an email at any of several allowed domains", async () => {
    state.authUser = { id: "user-1", email: "lorna@socialvalueengine.com" };
    state.organisation = { ...baseOrg, allowedDomain: "student.loucoll.ac.uk, socialvalueengine.com" };
    state.membershipQueue.push(null, null);
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(200);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(1);
  });

  it("rejects an email at none of several allowed domains, listing them", async () => {
    state.authUser = { id: "user-1", email: "someone@loucoll.ac.uk" };
    state.organisation = { ...baseOrg, allowedDomain: "student.loucoll.ac.uk, socialvalueengine.com" };
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("This organisation only accepts members with an @student.loucoll.ac.uk or @socialvalueengine.com email address.");
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(0);
  });

  it("rejects an email with no domain part when a restriction is set", async () => {
    state.authUser = { id: "user-1", email: "no-at-sign" };
    state.organisation = { ...baseOrg, allowedDomain: "acme.org" };
    const res = await request(makeApp()).post("/api/org/join").send(joinBody);
    expect(res.status).toBe(403);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(0);
  });
});

describe("the demo organisations are closed to real accounts", () => {
  const demoOrg = { ...baseOrg, id: "demo-org-0000000000000", name: "Demo Organisation", inviteCode: "DEMO-0000" };
  const uniOrg = { ...baseOrg, id: "uni-org-0000000000000", name: "My Impact University", inviteCode: "UNI-0000" };

  it.each([demoOrg, uniOrg])("refuses a real account joining $name", async (org) => {
    state.authUser = { id: "real-1", email: "sam@example.com" };
    state.organisation = org;

    const res = await request(makeApp()).post("/api/org/join").send({ inviteCode: org.inviteCode, orgId: org.id });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/demonstrations only/);
    expect(state.inserts.filter((i) => i.table === "org_members")).toHaveLength(0);
  });

  it("refuses at the invite check too, so the join screen says why", async () => {
    state.authUser = { id: "real-1", email: "sam@example.com" };
    state.organisation = demoOrg;

    const res = await request(makeApp()).post("/api/org/validate-invite").send({ inviteCode: "demo-0000" });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/demonstrations only/);
  });

  it("still lets a shared demo sign-in in", async () => {
    state.authUser = { id: "persona-1", email: "student@student.org" };
    state.organisation = demoOrg;
    state.membershipQueue.push(null);

    const res = await request(makeApp()).post("/api/org/validate-invite").send({ inviteCode: "DEMO-0000" });

    expect(res.status).toBe(200);
    expect(res.body.orgId).toBe(demoOrg.id);
  });

  it("leaves every other organisation open", async () => {
    state.authUser = { id: "real-1", email: "sam@example.com" };
    state.organisation = baseOrg;
    state.membershipQueue.push(null);

    const res = await request(makeApp()).post("/api/org/validate-invite").send({ inviteCode: "ACME1234" });

    expect(res.status).toBe(200);
  });
});

describe("invite emails from a shared demo sign-in", () => {
  const manager = { orgId: "demo-org-0000000000000", userId: "u-1", role: "manager", status: "active" };

  it("are refused, and nothing is recorded", async () => {
    state.authUser = { id: "u-1", email: "organisation@organisation.org" };
    state.membershipQueue.push(manager);

    const res = await request(makeApp()).post("/api/org/my/invites").send({ email: "stranger@example.com" });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("demo_sign_in");
    expect(state.inserts).toHaveLength(0);
  });

  it("are refused on a resend as well", async () => {
    state.authUser = { id: "u-1", email: "University@University.org" };
    state.membershipQueue.push(manager);

    const res = await request(makeApp()).post("/api/org/my/invites/inv-1/resend");

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("demo_sign_in");
  });

  it("are not refused for a real manager", async () => {
    state.authUser = { id: "mgr-1", email: "owner@acme.org" };
    state.membershipQueue.push({ orgId: "org-1", userId: "mgr-1", role: "manager", status: "active" });

    const res = await request(makeApp()).post("/api/org/my/invites").send({ email: "not-an-email" });

    // Past the demo check and on to the ordinary validation.
    expect(res.status).toBe(400);
  });
});
