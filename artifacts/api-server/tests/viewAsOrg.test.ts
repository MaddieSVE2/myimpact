import { beforeEach, describe, expect, it, vi } from "vitest";
import cookieParser from "cookie-parser";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";

// A super user looks inside an organisation without joining it
// (lib/viewAsOrg.ts): only they can, only to read, and only while the signed
// cookie and their own session agree.
const SECRET = "view-as-org-test-secret";

const state = vi.hoisted(() => ({
  organisation: null as Record<string, unknown> | null,
  membership: null as Record<string, unknown> | null,
  audit: [] as Array<{ action: string; metadata?: Record<string, unknown> }>,
  writes: 0,
}));

vi.mock("@workspace/db", () => ({
  db: {
    query: {
      organisationsTable: { findFirst: vi.fn(async () => state.organisation) },
      orgMembersTable: { findFirst: vi.fn(async () => state.membership) },
    },
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: "someone" }] }) }) }),
  },
  usersTable: {}, organisationsTable: {}, orgMembersTable: {},
}));
vi.mock("drizzle-orm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("drizzle-orm")>()),
  eq: () => ({}), and: () => ({}),
}));
vi.mock("../src/lib/auditLog.js", () => ({
  recordAuditEvent: vi.fn(async (e: { action: string; metadata?: Record<string, unknown> }) => { state.audit.push(e); }),
}));
vi.mock("../src/lib/orgSharing.js", () => ({ REVOKED_ORG_MESSAGE: "revoked" }));

process.env.SESSION_SECRET = SECRET;
const { VIEW_ENDED_MESSAGE, VIEW_ONLY_MESSAGE, VIEW_ORG_COOKIE, viewAsOrgGuard } = await import("../src/lib/viewAsOrg.js");
const { authenticate } = await import("../src/middleware/authenticate.js");
const { requireOrgManager } = await import("../src/lib/orgManager.js");
const { default: viewOrgRouter } = await import("../src/routes/admin-view-org.js");

const app = express();
app.use(express.json());
app.use(cookieParser());
const api = express.Router();
api.use(viewAsOrgGuard);
api.use("/admin", viewOrgRouter);
api.get("/org/whoami", authenticate, async (req, res) => {
  const m = await requireOrgManager(req as never, res);
  if (m) res.json({ orgId: m.orgId, role: m.role });
});
for (const path of ["/org/my/settings", "/impact/save", "/analytics/track", "/auth/logout"]) {
  api.post(path, (_req, res) => { state.writes += 1; res.json({ reached: true }); });
}
api.delete("/org/member", (_req, res) => { state.writes += 1; res.json({ reached: true }); });
app.use("/api", api);

const SUPER = { id: "maddie", email: "Maddie@SocialValueEngine.com" };
const ADMIN = { id: "lorna", email: "lorna@socialvalueengine.com" };
const session = (u: { id: string; email: string }) => `mi_session=${jwt.sign(u, SECRET)}`;
const viewToken = (claims: object = {}, expiresIn: "8h" | "-1s" = "8h", secret = SECRET) =>
  `${VIEW_ORG_COOKIE}=${jwt.sign({ purpose: "view-org", viewerId: SUPER.id, orgId: "org-x", ...claims }, secret, { expiresIn })}`;
const setCookie = (res: request.Response) => ((res.headers["set-cookie"] as unknown as string[] | undefined) ?? []).join("\n");

beforeEach(() => {
  state.organisation = { id: "org-x", name: "Org X", revokedAt: null };
  state.membership = null;
  state.audit = [];
  state.writes = 0;
});

describe("starting a view", () => {
  it("lets the super user in, whatever the case of their address, and records it", async () => {
    const res = await request(app).post("/api/admin/view-org").set("Cookie", session(SUPER)).send({ orgId: "org-x" });
    expect(res.status).toBe(200);
    expect(setCookie(res)).toContain(VIEW_ORG_COOKIE);
    expect(setCookie(res)).toContain("HttpOnly");
    expect(state.audit).toMatchObject([{ action: "org_view_started", metadata: { orgId: "org-x" } }]);
    const look = await request(app).get("/api/org/whoami")
      .set("Cookie", [session(SUPER), setCookie(res).split(";")[0]!]);
    expect(look.body).toEqual({ orgId: "org-x", role: "manager" });
  });

  it.each([["another admin", ADMIN], ["a member", { id: "m", email: "m@example.org" }]])("refuses %s", async (_who, user) => {
    const res = await request(app).post("/api/admin/view-org").set("Cookie", session(user)).send({ orgId: "org-x" });
    expect(res.status).toBe(403);
    expect(setCookie(res)).toBe("");
    expect((await request(app).get("/api/admin/view-org").set("Cookie", session(user))).body).toEqual({ allowed: false });
  });

  it("refuses an organisation that doesn't exist or has been revoked", async () => {
    const start = () => request(app).post("/api/admin/view-org").set("Cookie", session(SUPER)).send({ orgId: "org-x" });
    state.organisation = { id: "org-x", name: "Org X", revokedAt: new Date() };
    expect((await start()).status).toBe(409);
    state.organisation = null;
    expect((await start()).status).toBe(404);
    expect(state.audit).toEqual([]);
  });
});

describe("while viewing", () => {
  const cookies = () => [session(SUPER), viewToken()];

  it("reads as a manager of that organisation even when they manage another", async () => {
    state.membership = { orgId: "own-org", userId: SUPER.id, role: "manager", status: "active" };
    expect((await request(app).get("/api/org/whoami").set("Cookie", cookies())).body.orgId).toBe("org-x");
    expect((await request(app).get("/api/org/whoami").set("Cookie", session(SUPER))).body.orgId).toBe("own-org");
  });

  it("refuses every change", async () => {
    for (const res of [
      await request(app).post("/api/org/my/settings").set("Cookie", cookies()),
      await request(app).post("/api/impact/save").set("Cookie", cookies()),
      await request(app).delete("/api/org/member").set("Cookie", cookies()),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toBe(VIEW_ONLY_MESSAGE);
    }
    expect(state.writes).toBe(0);
  });

  it("drops usage tracking without an error", async () => {
    expect((await request(app).post("/api/analytics/track").set("Cookie", cookies())).status).toBe(200);
    expect(state.writes).toBe(0);
  });

  it("can stop, which is recorded, and can sign out", async () => {
    const res = await request(app).delete("/api/admin/view-org").set("Cookie", cookies());
    expect(setCookie(res)).toContain(`${VIEW_ORG_COOKIE}=;`);
    expect(state.audit).toMatchObject([{ action: "org_view_ended", metadata: { orgId: "org-x" } }]);
    expect((await request(app).post("/api/auth/logout").set("Cookie", cookies())).body).toEqual({ reached: true });
  });
});

describe("a view cookie that shouldn't work", () => {
  it.each([
    ["someone else's session", session({ id: "m", email: "m@example.org" })],
    ["another admin's session", session(ADMIN)],
    ["another admin's session, claiming to be theirs", session(ADMIN), viewToken({ viewerId: ADMIN.id })],
  ])("gives nothing with %s", async (_what, who, view = viewToken()) => {
    const res = await request(app).get("/api/org/whoami").set("Cookie", [who, view]);
    expect(res.status).toBe(404);
    expect(setCookie(res)).toContain(`${VIEW_ORG_COOKIE}=;`);
    // It doesn't get in the way of what that person does either.
    expect((await request(app).post("/api/org/my/settings").set("Cookie", [who, view])).body).toEqual({ reached: true });
  });

  it("gives nothing without a session", async () => {
    expect((await request(app).get("/api/org/whoami").set("Cookie", viewToken())).status).toBe(401);
  });

  it.each([
    ["signed with another secret", viewToken({}, "8h", "wrong")],
    ["made for another account", viewToken({ viewerId: "other" })],
    ["that is really a session", `${VIEW_ORG_COOKIE}=${jwt.sign({ ...SUPER, orgId: "org-x" }, SECRET)}`],
  ])("gives nothing when %s", async (_what, view) => {
    expect((await request(app).get("/api/org/whoami").set("Cookie", [session(SUPER), view])).status).toBe(404);
  });

  it("stops the first change after it runs out, so it can't land in the wrong account", async () => {
    const res = await request(app).post("/api/org/my/settings").set("Cookie", [session(SUPER), viewToken({}, "-1s")]);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe(VIEW_ENDED_MESSAGE);
    expect(setCookie(res)).toContain(`${VIEW_ORG_COOKIE}=;`);
    expect(state.writes).toBe(0);
  });

  it("can't be used as a session", async () => {
    const token = viewToken().split("=")[1]!;
    const res = await request(app).get("/api/org/whoami").set("Cookie", `mi_session=${token}`);
    expect(res.status).not.toBe(200);
  });
});
