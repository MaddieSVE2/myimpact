/**
 * Sending a run of emails without tripping Resend's rate limit.
 *
 * Resend allows 10 requests a second and refuses the rest with "Too many
 * requests". The monthly jobs used to send 25 at the same moment, so part of
 * every batch was refused (31 December 2026). A pacer starts at most
 * SENDS_PER_SECOND emails a second, which leaves room for the sign-in links
 * and other emails the site sends meanwhile. A rate-limit refusal, a fault at
 * Resend or a network error is tried again after a wait, and no other email
 * starts during that wait.
 *
 * An address Resend will never accept (its "Invalid `to` field" refusal) comes
 * back as "refused". Trying again cannot help, so a job notes it and carries
 * on, and one bad address does not mark a whole run as failed.
 */

export const SENDS_PER_SECOND = 5;

/** The wait before the second, third and fourth try of one email. */
export const RETRY_WAITS_MS: readonly number[] = [1000, 2000, 4000];

/** The error Resend returns from emails.send(). */
export interface SendError {
  name?: string | null;
  message?: string | null;
  statusCode?: number | null;
}

export type SendErrorKind =
  /** Too many requests in one second: wait and try again. */
  | "rate-limited"
  /** A fault at Resend or on the network: wait and try again. */
  | "transient"
  /** Resend will never send to this address. */
  | "address-refused"
  /** Anything else, such as a bad API key or a used-up quota: trying again cannot help. */
  | "permanent";

export function classifySendError(error: SendError, thrown = false): SendErrorKind {
  const name = error.name ?? "";
  const status = error.statusCode ?? null;
  // A quota is also a 429, but it does not clear in a few seconds.
  if (name === "daily_quota_exceeded" || name === "monthly_quota_exceeded") return "permanent";
  if (name === "rate_limit_exceeded" || status === 429) return "rate-limited";
  if ((name === "validation_error" || status === 422) && /invalid\s+`?to`?\s+field/i.test(error.message ?? "")) {
    return "address-refused";
  }
  if (thrown || name === "application_error" || name === "internal_server_error" || (status !== null && status >= 500)) {
    return "transient";
  }
  return "permanent";
}

/** One line for the logs, e.g. `429 rate_limit_exceeded: Too many requests.` */
export function describeSendError(error: SendError): string {
  return [error.statusCode, error.name ? `${error.name}:` : null, error.message ?? "no message"]
    .filter((part) => part !== null && part !== undefined && part !== "")
    .join(" ");
}

export type SendOutcome =
  | { status: "sent"; attempts: number }
  /** The address will never be accepted. Not worth another try. */
  | { status: "refused"; error: string }
  | { status: "failed"; error: string; attempts: number };

export interface EmailPacer {
  /**
   * Waits for its turn, then calls `send` (a call to client.emails.send),
   * trying again after a rate-limit refusal or a fault. Never throws.
   */
  send(send: () => Promise<{ error: SendError | null }>): Promise<SendOutcome>;
}

export interface EmailPacerOptions {
  perSecond?: number;
  retryWaitsMs?: readonly number[];
  /** For tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function createEmailPacer(options: EmailPacerOptions = {}): EmailPacer {
  const gapMs = 1000 / (options.perSecond ?? SENDS_PER_SECOND);
  const retryWaitsMs = options.retryWaitsMs ?? RETRY_WAITS_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());
  /** The earliest the next email may start. */
  let nextAt = 0;

  // Hands out start times one gap apart, so emails sent side by side are
  // spaced as well as emails sent one after another.
  async function turn(): Promise<void> {
    const at = Math.max(now(), nextAt);
    nextAt = at + gapMs;
    const wait = at - now();
    if (wait > 0) await sleep(wait);
  }

  return {
    async send(send) {
      for (let attempt = 1; ; attempt++) {
        await turn();
        let error: SendError | null;
        let thrown = false;
        try {
          ({ error } = await send());
        } catch (err) {
          thrown = true;
          error = { message: err instanceof Error ? err.message : String(err) };
        }
        if (!error) return { status: "sent", attempts: attempt };

        const kind = classifySendError(error, thrown);
        if (kind === "address-refused") return { status: "refused", error: describeSendError(error) };
        const wait = retryWaitsMs[attempt - 1];
        if ((kind === "rate-limited" || kind === "transient") && wait !== undefined) {
          // Hold back every email, not only this one: the limit is shared.
          nextAt = Math.max(nextAt, now() + wait);
          continue;
        }
        return { status: "failed", error: describeSendError(error), attempts: attempt };
      }
    },
  };
}
