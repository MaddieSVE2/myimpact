import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";

// The test-only routes hand out sign-in tokens for any account and delete
// users. They must never answer on the live site, even if E2E_TEST_MODE is
// set there by mistake.
vi.mock("@workspace/db", () => {
  const tableTag = (name: string) => ({ __tableName: name });
  return {
    db: { query: {} },
    usersTable: tableTag("users"),
    magicTokensTable: tableTag("magic_tokens"),
    organisationsTable: tableTag("organisations"),
    orgMembersTable: tableTag("org_members"),
    orgRegistrationsTable: tableTag("org_registrations"),
    orgSurveysTable: tableTag("org_surveys"),
    challengesTable: tableTag("challenges"),
    challengeParticipantsTable: tableTag("challenge_participants"),
    recordVerificationsTable: tableTag("record_verifications"),
    localCharityAreasTable: tableTag("local_charity_areas"),
    localCharitySuggestionsTable: tableTag("local_charity_suggestions"),
  };
});
vi.mock("../src/lib/userDeletion.js", () => ({ eraseUserData: vi.fn(async () => undefined) }));
vi.mock("../src/lib/premappedCharities.js", () => ({ CURRENT_GENERATION_VERSION: 2 }));

import { dropE2eTestModeWhenLive, isLiveDeployment, testOnlyRoutesEnabled } from "../src/lib/e2eTestMode.js";

const { default: testOnlyRouter } = await import("../src/routes/test-only.js");
const app = express();
app.use(express.json());
app.use("/api/test", testOnlyRouter);

// /reset-user answers 400 "email required" before it touches the database,
// so it shows whether a request got past the guard.
const reach = () => request(app).post("/api/test/reset-user").send({});

const saved = { flag: process.env.E2E_TEST_MODE, live: process.env.REPLIT_DEPLOYMENT };
const setEnv = (flag: string | undefined, live: string | undefined) => {
  if (flag === undefined) delete process.env.E2E_TEST_MODE;
  else process.env.E2E_TEST_MODE = flag;
  if (live === undefined) delete process.env.REPLIT_DEPLOYMENT;
  else process.env.REPLIT_DEPLOYMENT = live;
};

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}).mockClear());
afterEach(() => setEnv(saved.flag, saved.live));

describe("the test-only routes", () => {
  it("answer where the end-to-end tests run", async () => {
    setEnv("1", undefined);
    const res = await reach();
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("email required");
  });

  it("are not found without the flag", async () => {
    setEnv(undefined, undefined);
    expect((await reach()).status).toBe(404);
  });

  it("are not found in a live deployment, even with the flag set", async () => {
    setEnv("1", "1");
    expect((await reach()).status).toBe(404);
  });
});

describe("the flag in a live deployment", () => {
  it("is removed at start-up and the mistake is logged", () => {
    const env: Record<string, string | undefined> = { E2E_TEST_MODE: "1", REPLIT_DEPLOYMENT: "1" };
    expect(dropE2eTestModeWhenLive(env)).toBe(true);
    expect(env.E2E_TEST_MODE).toBeUndefined();
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  it("is left alone anywhere else", () => {
    const env: Record<string, string | undefined> = { E2E_TEST_MODE: "1" };
    expect(dropE2eTestModeWhenLive(env)).toBe(false);
    expect(env.E2E_TEST_MODE).toBe("1");
    expect(console.error).not.toHaveBeenCalled();
    expect(dropE2eTestModeWhenLive({ REPLIT_DEPLOYMENT: "1" })).toBe(false);
  });

  it("is read through one pair of checks", () => {
    expect(isLiveDeployment({ REPLIT_DEPLOYMENT: "1" })).toBe(true);
    expect(isLiveDeployment({ NODE_ENV: "production" })).toBe(false);
    expect(testOnlyRoutesEnabled({ E2E_TEST_MODE: "1" })).toBe(true);
    expect(testOnlyRoutesEnabled({ E2E_TEST_MODE: "1", REPLIT_DEPLOYMENT: "1" })).toBe(false);
    expect(testOnlyRoutesEnabled({ E2E_TEST_MODE: "true" })).toBe(false);
  });
});
