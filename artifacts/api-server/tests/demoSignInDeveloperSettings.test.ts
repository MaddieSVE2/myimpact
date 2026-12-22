import { describe, it, expect, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";

// The shared demo sign-ins are public, so they cannot create an API key or a
// webhook (routes/org-admin.ts). A real manager still can.
const state = vi.hoisted(() => ({
  authUser: { id: "user-1", email: "manager@example.org" },
  inserts: [] as Array<{ table: string; values: unknown }>,
}));

vi.mock("@workspace/db", () => {
  const tableTag = (name: string) => ({ __tableName: name });
  return {
    db: {
      query: {
        orgMembersTable: {
          findFirst: vi.fn(async () => ({ orgId: "demo-org-0000000000000", userId: "user-1", role: "manager", status: "active" })),
        },
      },
      insert: (table: { __tableName: string }) => ({
        values: async (values: unknown) => {
          state.inserts.push({ table: table.__tableName, values });
        },
      }),
    },
    orgApiKeysTable: tableTag("org_api_keys"),
    orgWebhooksTable: tableTag("org_webhooks"),
    orgMembersTable: tableTag("org_members"),
    organisationsTable: tableTag("organisations"),
    webhookDeliveriesTable: tableTag("webhook_deliveries"),
  };
});

vi.mock("../src/middleware/authenticate.js", () => ({
  authenticate: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { user?: { id: string; email: string } }).user = state.authUser;
    next();
  },
}));
vi.mock("../src/lib/orgSharing.js", () => ({
  getOrgSharingContext: vi.fn(async () => ({ revoked: false })),
  REVOKED_ORG_MESSAGE: "revoked",
}));
vi.mock("../src/lib/webhookDispatcher.js", () => ({ SUPPORTED_EVENTS: ["member.joined"] }));

const { default: orgAdminRouter } = await import("../src/routes/org-admin.js");

const app = express();
app.use(express.json());
app.use("/api/org", orgAdminRouter);

const newKey = () => request(app).post("/api/org/api-keys").send({ label: "Test key" });
const newWebhook = () =>
  request(app).post("/api/org/webhooks").send({ url: "https://example.org/hook", events: ["member.joined"] });

beforeEach(() => {
  state.authUser = { id: "user-1", email: "manager@example.org" };
  state.inserts.length = 0;
});

describe("developer settings from a shared demo sign-in", () => {
  it.each([
    ["an API key", newKey],
    ["a webhook", newWebhook],
  ])("cannot create %s", async (_what, create) => {
    state.authUser = { id: "user-1", email: "organisation@organisation.org" };

    const res = await create();

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("demo_sign_in");
    expect(res.body.rawKey).toBeUndefined();
    expect(res.body.secret).toBeUndefined();
    expect(state.inserts).toHaveLength(0);
  });

  it("lets a real manager create an API key", async () => {
    const res = await newKey();
    expect(res.status).toBe(201);
    expect(state.inserts.map((i) => i.table)).toEqual(["org_api_keys"]);
  });

  it("lets a real manager create a webhook", async () => {
    const res = await newWebhook();
    expect(res.status).toBe(201);
    expect(state.inserts.map((i) => i.table)).toEqual(["org_webhooks"]);
  });
});
