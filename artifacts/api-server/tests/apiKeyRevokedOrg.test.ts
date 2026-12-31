import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Response } from "express";

// A revoked organisation loses API access at once. Its keys are not
// themselves revoked, so the organisation is checked on every request.
const state = vi.hoisted(() => ({
  key: null as null | { id: string; orgId: string; label: string; scopes: string[] },
  org: null as null | { revokedAt: Date | null },
  lastUsedUpdates: 0,
}));

vi.mock("@workspace/db", () => {
  const tableTag = (name: string) => ({ __tableName: name });
  return {
    db: {
      query: {
        orgApiKeysTable: { findFirst: vi.fn(async () => state.key ?? undefined) },
        organisationsTable: { findFirst: vi.fn(async () => state.org ?? undefined) },
      },
      update: () => ({
        set: () => ({
          where: async () => {
            state.lastUsedUpdates++;
          },
        }),
      }),
    },
    orgApiKeysTable: tableTag("org_api_keys"),
    organisationsTable: tableTag("organisations"),
  };
});
vi.mock("../src/lib/orgSharing.js", () => ({ REVOKED_ORG_MESSAGE: "This organisation's access has been revoked." }));

import { authenticateApiKey, type ApiKeyRequest } from "../src/middleware/apiKeyAuth.js";
import { generateApiKey } from "../src/lib/orgApiKey.js";

async function call(authorization: string | undefined) {
  const req = { header: (name: string) => (name.toLowerCase() === "authorization" ? authorization : undefined) } as unknown as ApiKeyRequest;
  const sent = { status: 0, body: undefined as unknown };
  const res = {
    status(code: number) {
      sent.status = code;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
      return this;
    },
  } as unknown as Response;
  const next = vi.fn();
  await authenticateApiKey(req, res, next);
  return { req, sent, next };
}

const bearer = () => `Bearer ${generateApiKey().rawKey}`;

beforeEach(() => {
  state.key = { id: "key-1", orgId: "org-1", label: "Reporting", scopes: ["read"] };
  state.org = { revokedAt: null };
  state.lastUsedUpdates = 0;
});

describe("an organisation API key", () => {
  it("works while its organisation is active", async () => {
    const { req, sent, next } = await call(bearer());
    expect(next).toHaveBeenCalledTimes(1);
    expect(sent.status).toBe(0);
    expect(req.apiKey).toEqual({ id: "key-1", orgId: "org-1", label: "Reporting", scopes: ["read"] });
    expect(state.lastUsedUpdates).toBe(1);
  });

  it("is refused once its organisation is revoked", async () => {
    state.org = { revokedAt: new Date("2026-12-01T00:00:00Z") };
    const { req, sent, next } = await call(bearer());
    expect(next).not.toHaveBeenCalled();
    expect(sent.status).toBe(403);
    expect(sent.body).toEqual({ error: "This organisation's access has been revoked.", code: "org_revoked" });
    expect(req.apiKey).toBeUndefined();
    expect(state.lastUsedUpdates).toBe(0);
  });

  it("is refused when its organisation no longer exists", async () => {
    state.org = null;
    const { sent, next } = await call(bearer());
    expect(next).not.toHaveBeenCalled();
    expect(sent.status).toBe(401);
  });

  it("is refused when the key itself is unknown or revoked", async () => {
    state.key = null;
    const { sent, next } = await call(bearer());
    expect(next).not.toHaveBeenCalled();
    expect(sent.status).toBe(401);
  });

  it("is refused without a well-formed header", async () => {
    expect((await call(undefined)).sent.status).toBe(401);
    expect((await call("Bearer not-a-key")).sent.status).toBe(401);
  });
});
