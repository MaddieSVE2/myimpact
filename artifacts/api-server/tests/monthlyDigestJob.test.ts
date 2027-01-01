/**
 * How the monthly digest job sends, against a fake database and a fake
 * Resend: one email at a time, another try when Resend says too many
 * requests, and a failed run when someone's email could not be sent, so the
 * scheduler tries again. What goes in the email is tested elsewhere.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  users: [] as Row[],
  /** Ids of the users marked as sent (users.last_digest_sent_at). */
  markedSent: [] as unknown[],
  sends: [] as Row[],
  /** Errors Resend answers with, per address, one for each try in turn. */
  errorsFor: {} as Record<string, Row[]>,
  /** Addresses Resend fails every time. */
  failFor: [] as string[],
  inFlight: 0,
  maxInFlight: 0,
  pushes: [] as unknown[],
}));

/** The values bound into a drizzle condition, e.g. the id in eq(users.id, x). */
function paramsOf(sql: unknown): unknown[] {
  const chunks = (sql as { queryChunks?: unknown[] } | null)?.queryChunks ?? [];
  return chunks.flatMap((c) => {
    if (!c || typeof c !== "object") return [];
    if ((c as object).constructor?.name === "Param") return [(c as { value: unknown }).value];
    return paramsOf(c);
  });
}

vi.mock("@workspace/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@workspace/db")>();
  const db = {
    // The "has at least one record" subquery: never run on its own.
    selectDistinct: () => ({ from: () => [] as string[] }),
    select: () => ({ from: () => ({ where: async () => state.users }) }),
    update: () => ({
      set: () => ({
        where: async (cond: unknown) => {
          state.markedSent.push(paramsOf(cond)[0]);
        },
      }),
    }),
  };
  return { ...real, db };
});

vi.mock("../src/lib/resend.js", () => ({
  getUncachableResendClient: async () => ({
    fromEmail: "My Impact <team@example.org>",
    client: {
      emails: {
        send: async (payload: Row) => {
          state.sends.push(payload);
          state.maxInFlight = Math.max(state.maxInFlight, ++state.inFlight);
          await Promise.resolve();
          state.inFlight--;
          const queued = state.errorsFor[String(payload.to)]?.shift();
          if (queued) return { data: null, error: queued };
          return state.failFor.includes(String(payload.to))
            ? { data: null, error: { name: "application_error", message: "Resend is down" } }
            : { data: { id: "re_1" }, error: null };
        },
      },
    },
  }),
}));

vi.mock("../src/lib/push.js", () => ({
  sendPushSafely: async (userId: unknown) => {
    state.pushes.push(userId);
  },
}));

vi.mock("../src/lib/digestData.js", () => ({
  previousMonthRange: () => ({
    start: new Date("2026-12-01T00:00:00Z"),
    end: new Date("2027-01-01T00:00:00Z"),
    monthLabel: "December 2026",
  }),
  buildMonthlyDigest: async () => ({ monthLabel: "December 2026", hasActivityThisMonth: true }),
}));

vi.mock("../src/lib/digestEmail.js", () => ({
  buildDigestEmail: () => "<p>recap</p>",
  buildDigestPlainText: () => "recap",
  buildDigestSubject: () => "Your December 2026 recap",
}));

// The real pacing and retries, without the waiting.
vi.mock("../src/lib/emailPacing.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/lib/emailPacing.js")>();
  return { ...real, createEmailPacer: () => real.createEmailPacer({ sleep: async () => {} }) };
});

import { runMonthlyDigest } from "../src/jobs/monthlyDigest.js";
import { RETRY_WAITS_MS } from "../src/lib/emailPacing.js";

const RATE_LIMITED = {
  name: "rate_limit_exceeded",
  statusCode: 429,
  message: "Too many requests. You can only make 10 requests per second.",
};

const user = (id: string, email: string) => ({
  id,
  email,
  displayName: "Jo",
  unsubscribeToken: `token-${id}`,
  lastDigestSentAt: null,
});

const sendsTo = (email: string) => state.sends.filter((s) => s.to === email);

beforeEach(() => {
  state.users = [user("u1", "jo@example.org"), user("u2", "sam@example.org")];
  state.markedSent = [];
  state.sends = [];
  state.errorsFor = {};
  state.failFor = [];
  state.inFlight = 0;
  state.maxInFlight = 0;
  state.pushes = [];
  process.env.APP_URL = "https://myimpact.uk";
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the monthly digest job", () => {
  it("sends one email at a time, never a batch at once, and marks each member as sent", async () => {
    state.users = Array.from({ length: 30 }, (_, i) => user(`u${i}`, `member${i}@example.org`));
    expect(await runMonthlyDigest(["--skip-recently-sent"])).toBe(true);
    expect(state.sends).toHaveLength(30);
    expect(state.maxInFlight).toBe(1);
    expect(state.markedSent).toHaveLength(30);
    expect(state.pushes).toHaveLength(30);
  });

  it("tries again when Resend says too many requests", async () => {
    state.errorsFor = { "jo@example.org": [RATE_LIMITED, RATE_LIMITED] };
    expect(await runMonthlyDigest(["--skip-recently-sent"])).toBe(true);
    expect(sendsTo("jo@example.org")).toHaveLength(3);
    expect(sendsTo("sam@example.org")).toHaveLength(1);
    expect(state.markedSent.sort()).toEqual(["u1", "u2"]);
  });

  it("reports a failed run when someone's email could not be sent, and leaves them to the retry", async () => {
    state.failFor = ["jo@example.org"];
    expect(await runMonthlyDigest(["--skip-recently-sent"])).toBe(false);
    expect(sendsTo("jo@example.org")).toHaveLength(RETRY_WAITS_MS.length + 1);
    // Everyone else still gets theirs, and only they are marked as sent.
    expect(sendsTo("sam@example.org")).toHaveLength(1);
    expect(state.markedSent).toEqual(["u2"]);
    expect(state.pushes).toEqual(["u2"]);
  });

  it("skips an address Resend will never accept, without failing the run", async () => {
    state.errorsFor = {
      "jo@example.org": [
        { name: "validation_error", statusCode: 422, message: "Invalid `to` field. Please use our testing email address." },
      ],
    };
    expect(await runMonthlyDigest(["--skip-recently-sent"])).toBe(true);
    expect(sendsTo("jo@example.org")).toHaveLength(1);
    expect(state.markedSent).toEqual(["u2"]);
  });

  it("sends nothing on a dry run", async () => {
    expect(await runMonthlyDigest(["--dry-run"])).toBe(true);
    expect(state.sends).toHaveLength(0);
    expect(state.markedSent).toHaveLength(0);
  });
});
