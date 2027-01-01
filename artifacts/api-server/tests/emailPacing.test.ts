/**
 * The paced sender: that a run of emails stays under Resend's limit however
 * it is started, that a rate-limit refusal or a fault is tried again after a
 * wait, and that an address Resend will never accept is not retried.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  classifySendError,
  createEmailPacer,
  describeSendError,
  RETRY_WAITS_MS,
  SENDS_PER_SECOND,
  type SendError,
} from "../src/lib/emailPacing.js";

const RATE_LIMITED: SendError = {
  name: "rate_limit_exceeded",
  statusCode: 429,
  message: "Too many requests. You can only make 10 requests per second.",
};
const BAD_ADDRESS: SendError = {
  name: "validation_error",
  statusCode: 422,
  message: "Invalid `to` field. Please use our testing email address instead of domains like `example.com`.",
};

const ok = { error: null };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-31T16:16:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

/** Runs `work` to the end, letting every wait pass. */
async function settle<T>(work: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return work;
}

/** Milliseconds since the test began. */
const started = Date.parse("2026-12-31T16:16:00Z");
const elapsed = () => Date.now() - started;

describe("classifySendError", () => {
  it("tells a rate-limit refusal from a used-up quota", () => {
    expect(classifySendError(RATE_LIMITED)).toBe("rate-limited");
    expect(classifySendError({ statusCode: 429, message: "Too many requests" })).toBe("rate-limited");
    expect(classifySendError({ name: "daily_quota_exceeded", statusCode: 429 })).toBe("permanent");
    expect(classifySendError({ name: "monthly_quota_exceeded", statusCode: 429 })).toBe("permanent");
  });

  it("only calls it a refused address when Resend names the `to` field", () => {
    expect(classifySendError(BAD_ADDRESS)).toBe("address-refused");
    // As the production log printed it, without the backticks.
    expect(
      classifySendError({ name: "validation_error", message: "Invalid to field. Please use our testing email address." }),
    ).toBe("address-refused");
    // A mistake of ours in another field must still fail the run.
    expect(classifySendError({ name: "validation_error", statusCode: 422, message: "Invalid `from` field." })).toBe(
      "permanent",
    );
  });

  it("treats faults at Resend and network errors as worth another try", () => {
    expect(classifySendError({ name: "application_error", message: "Resend is down" })).toBe("transient");
    expect(classifySendError({ name: "internal_server_error", statusCode: 500 })).toBe("transient");
    expect(classifySendError({ statusCode: 503 })).toBe("transient");
    expect(classifySendError({ message: "fetch failed" }, true)).toBe("transient");
  });

  it("does not retry what another try cannot fix", () => {
    expect(classifySendError({ name: "invalid_api_key", statusCode: 403 })).toBe("permanent");
    expect(classifySendError({ name: "missing_required_field", statusCode: 422, message: "Missing `subject`." })).toBe(
      "permanent",
    );
  });
});

describe("describeSendError", () => {
  it("fits the error on one line", () => {
    expect(describeSendError(RATE_LIMITED)).toBe(
      "429 rate_limit_exceeded: Too many requests. You can only make 10 requests per second.",
    );
    expect(describeSendError({ message: "fetch failed" })).toBe("fetch failed");
    expect(describeSendError({})).toBe("no message");
  });
});

describe("createEmailPacer", () => {
  it("spaces out 25 emails started at the same moment, as the monthly jobs used to send them", async () => {
    const pacer = createEmailPacer();
    const startedAt: number[] = [];
    const outcomes = await settle(
      Promise.all(
        Array.from({ length: 25 }, () =>
          pacer.send(async () => {
            startedAt.push(elapsed());
            return ok;
          }),
        ),
      ),
    );

    expect(outcomes.every((o) => o.status === "sent")).toBe(true);
    expect(startedAt).toHaveLength(25);
    const gap = 1000 / SENDS_PER_SECOND;
    for (let i = 1; i < startedAt.length; i++) expect(startedAt[i]! - startedAt[i - 1]!).toBeGreaterThanOrEqual(gap);
    // Never more than the pace in any one second, and so well under Resend's 10.
    for (const t of startedAt) {
      expect(startedAt.filter((other) => other >= t && other < t + 1000).length).toBeLessThanOrEqual(SENDS_PER_SECOND);
    }
  });

  it("does not wait before the first email, or when emails are already slower than the pace", async () => {
    const pacer = createEmailPacer();
    const startedAt: number[] = [];
    const slow = async () => {
      startedAt.push(elapsed());
      await new Promise((r) => setTimeout(r, 300));
      return ok;
    };
    await settle(
      (async () => {
        await pacer.send(slow);
        await pacer.send(slow);
      })(),
    );
    expect(startedAt).toEqual([0, 300]);
  });

  it("tries again after a rate-limit refusal, waiting longer each time", async () => {
    const pacer = createEmailPacer();
    const attemptsAt: number[] = [];
    const answers = [RATE_LIMITED, RATE_LIMITED, null];
    const outcome = await settle(
      pacer.send(async () => {
        attemptsAt.push(elapsed());
        return { error: answers.shift() ?? null };
      }),
    );
    expect(outcome).toEqual({ status: "sent", attempts: 3 });
    expect(attemptsAt).toEqual([0, RETRY_WAITS_MS[0], RETRY_WAITS_MS[0]! + RETRY_WAITS_MS[1]!]);
  });

  it("starts no other email during that wait", async () => {
    const pacer = createEmailPacer();
    const log: string[] = [];
    const answers = [RATE_LIMITED, null];
    await settle(
      (async () => {
        await pacer.send(async () => {
          log.push(`first at ${elapsed()}`);
          return { error: answers.shift() ?? null };
        });
        await pacer.send(async () => {
          log.push(`second at ${elapsed()}`);
          return ok;
        });
      })(),
    );
    expect(log).toEqual(["first at 0", "first at 1000", "second at 1200"]);
  });

  it("gives up after the last wait and says why", async () => {
    const pacer = createEmailPacer();
    let calls = 0;
    const outcome = await settle(
      pacer.send(async () => {
        calls++;
        return { error: RATE_LIMITED };
      }),
    );
    expect(calls).toBe(RETRY_WAITS_MS.length + 1);
    expect(outcome).toEqual({
      status: "failed",
      attempts: RETRY_WAITS_MS.length + 1,
      error: "429 rate_limit_exceeded: Too many requests. You can only make 10 requests per second.",
    });
  });

  it("tries again when the request itself throws, and never throws to the job", async () => {
    const pacer = createEmailPacer();
    let calls = 0;
    const outcome = await settle(
      pacer.send(async () => {
        calls++;
        if (calls < 3) throw new Error("fetch failed");
        return ok;
      }),
    );
    expect(outcome).toEqual({ status: "sent", attempts: 3 });

    const always = await settle(
      pacer.send(async () => {
        throw new Error("fetch failed");
      }),
    );
    expect(always).toMatchObject({ status: "failed", error: "fetch failed" });
  });

  it("asks once about an address Resend will never accept", async () => {
    const pacer = createEmailPacer();
    let calls = 0;
    const outcome = await settle(
      pacer.send(async () => {
        calls++;
        return { error: BAD_ADDRESS };
      }),
    );
    expect(calls).toBe(1);
    expect(outcome.status).toBe("refused");
    expect(outcome).toHaveProperty("error", expect.stringContaining("Invalid `to` field"));
  });

  it("asks once when another try cannot help", async () => {
    const pacer = createEmailPacer();
    let calls = 0;
    const outcome = await settle(
      pacer.send(async () => {
        calls++;
        return { error: { name: "invalid_api_key", statusCode: 403, message: "API key is invalid" } };
      }),
    );
    expect(calls).toBe(1);
    expect(outcome).toEqual({ status: "failed", attempts: 1, error: "403 invalid_api_key: API key is invalid" });
  });
});
