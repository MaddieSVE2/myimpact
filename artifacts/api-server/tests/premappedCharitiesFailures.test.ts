import { describe, it, expect, beforeEach, vi } from "vitest";

// What the local charity job does when the AI service fails. On 24 December
// 2026 the service refused a retired model: the job tried every category of
// 52 areas twice and logged a stack trace each time (about 3,500 lines),
// then marked the areas as freshly generated.
const state = vi.hoisted(() => ({
  create: null as unknown as ReturnType<typeof import("vitest").vi.fn>,
  selects: [] as unknown[][],
  updates: [] as Array<Record<string, unknown>>,
  inserts: [] as string[],
}));

vi.mock("@workspace/integrations-openai-ai-server", () => ({
  openai: { chat: { completions: { create: (...args: unknown[]) => state.create(...args) } } },
}));

vi.mock("@workspace/db", () => {
  const tableTag = (name: string) => ({ __tableName: name });
  const rows = () => {
    const result = Promise.resolve(state.selects.shift() ?? []);
    const chain: Record<string, unknown> = {
      from: () => chain,
      where: () => chain,
      then: (ok: (v: unknown[]) => unknown, fail?: (e: unknown) => unknown) => result.then(ok, fail),
    };
    return chain;
  };
  return {
    db: {
      select: rows,
      insert: (table: { __tableName: string }) => ({
        values: () => {
          state.inserts.push(table.__tableName);
          return { onConflictDoUpdate: async () => undefined, onConflictDoNothing: async () => undefined };
        },
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          state.updates.push(values);
          return { where: async () => undefined };
        },
      }),
    },
    localCharityAreasTable: tableTag("local_charity_areas"),
    localCharitySuggestionsTable: tableTag("local_charity_suggestions"),
  };
});
vi.mock("../src/lib/charity-commission.js", () => ({ verifyCharityName: vi.fn(async () => null) }));
vi.mock("../src/lib/oscr.js", () => ({ verifyOSCRCharityName: vi.fn(async () => null) }));
vi.mock("../src/lib/volunteerRecruitment.js", () => ({ detectVolunteerRecruitment: vi.fn(async () => undefined) }));
vi.mock("../src/lib/charityOverrides.js", () => ({ getOverridesForAuthority: vi.fn(async () => []), mergeOverrides: vi.fn() }));
vi.mock("../src/lib/localCharityVotes.js", () => ({ cleanupOrphanedVotes: vi.fn(async () => undefined) }));

import {
  MAIN_CATEGORIES,
  SWEEP_MAX_FAILED_AREAS_IN_A_ROW,
  areaFailedOutright,
  generateForAuthority,
  runPremappedRefreshSweep,
  sweepStopReason,
} from "../src/lib/premappedCharities.js";

const apiError = (status: number, message: string, code?: string) =>
  Object.assign(new Error(`${status} ${message}`), { status, code });
const retired = () => apiError(400, "Model 'gpt-5-mini' is not supported.", "UNSUPPORTED_MODEL");
const nothingFound = { choices: [{ message: { content: '{"places":[]}' } }] };

let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  state.create = vi.fn();
  state.selects = [];
  state.updates = [];
  state.inserts = [];
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  errors.mockClear();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("generating one area when the AI service does not offer the model", () => {
  it("asks once, logs one line and leaves the area for the next sweep", async () => {
    state.create.mockRejectedValue(retired());
    state.selects.push([{ count: 0 }]);

    const outcome = await generateForAuthority("Liverpool", "England");

    expect(outcome).toEqual({ stored: 0, failed: 1, modelUnavailable: true });
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]).toHaveLength(1);
    const line = String(errors.mock.calls[0][0]);
    expect(line).toContain("Liverpool");
    expect(line).toContain("400 UNSUPPORTED_MODEL");
    expect(line).not.toContain("\n");
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].status).toBe("failed");
    expect(state.updates[0]).not.toHaveProperty("lastGeneratedAt");
    expect(state.updates[0]).not.toHaveProperty("generationVersion");
  });

  it("keeps an area with earlier suggestions ready, still without marking it fresh", async () => {
    state.create.mockRejectedValue(retired());
    state.selects.push([{ count: 4 }]);

    await generateForAuthority("Liverpool", "England");

    expect(state.updates[0].status).toBe("ready");
    expect(state.updates[0]).not.toHaveProperty("lastGeneratedAt");
  });
});

describe("generating one area through other failures", () => {
  it("tries every category, and still logs one line for the area", async () => {
    state.create.mockRejectedValue(apiError(500, "Upstream error"));
    state.selects.push([{ count: 0 }]);

    const outcome = await generateForAuthority("Leeds", "England");

    expect(outcome).toEqual({ stored: 0, failed: MAIN_CATEGORIES.length, modelUnavailable: false });
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toContain(`${MAIN_CATEGORIES.length} of ${MAIN_CATEGORIES.length} categories failed`);
    expect(state.updates[0]).not.toHaveProperty("lastGeneratedAt");
  });

  it("marks the area fresh when nothing failed, even with nothing to suggest", async () => {
    state.create.mockResolvedValue(nothingFound);
    state.selects.push([{ count: 0 }]);

    const outcome = await generateForAuthority("Leeds", "England");

    expect(outcome).toEqual({ stored: 0, failed: 0, modelUnavailable: false });
    expect(errors).not.toHaveBeenCalled();
    expect(state.updates[0].status).toBe("ready");
    expect(state.updates[0].lastGeneratedAt).toBeInstanceOf(Date);
    expect(state.updates[0]).toHaveProperty("generationVersion");
  });
});

describe("the refresh sweep", () => {
  it("stops at the first area when the model is not offered", async () => {
    state.create.mockRejectedValue(retired());
    const areas = ["Liverpool", "Leeds", "Cardiff", "Glasgow", "Bristol"].map((localAuthority) => ({
      localAuthority,
      country: "England",
    }));
    state.selects.push(areas, [{ count: 0 }]);

    expect(await runPremappedRefreshSweep()).toBe(5);

    expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.updates).toHaveLength(1);
    const lines = errors.mock.calls.map((call) => String(call[0]));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("sweep stopped: the AI service does not offer the model. 4 area(s) left");
  });

  it("gives up after several areas in a row fail outright, and not before", () => {
    const failedOutright = { stored: 0, failed: 9, modelUnavailable: false };
    expect(areaFailedOutright(failedOutright)).toBe(true);
    expect(areaFailedOutright({ stored: 2, failed: 7, modelUnavailable: false })).toBe(false);
    expect(areaFailedOutright({ stored: 0, failed: 0, modelUnavailable: false })).toBe(false);
    expect(sweepStopReason(failedOutright, SWEEP_MAX_FAILED_AREAS_IN_A_ROW - 1)).toBeNull();
    expect(sweepStopReason(failedOutright, SWEEP_MAX_FAILED_AREAS_IN_A_ROW)).toMatch(/areas in a row failed/);
    expect(sweepStopReason({ stored: 0, failed: 1, modelUnavailable: true }, 1)).toMatch(/does not offer the model/);
  });
});
