/**
 * The model every text AI feature asks for: Sidekick, the charity
 * suggestions, the activity pricing helper, the email inbox and the
 * reflection prompts.
 *
 * It lives here, once, because models are retired. `gpt-5-mini` was shut
 * down by OpenAI on 11 December 2026 and Replit's AI service then refused
 * it, which took all of those features down at the same time. When that
 * happens again, change this line.
 *
 * The name must be one Replit's AI service supports:
 * https://docs.replit.com/references/integrations/replit-ai-integrations
 * and OpenAI's retirement dates are at
 * https://developers.openai.com/api/docs/deprecations
 *
 * The cost estimate behind the Sidekick budget alerts (aiUsage.ts) uses the
 * prices in AI_GPT5_MINI_INPUT_PRICE_PER_1K and AI_GPT5_MINI_OUTPUT_PRICE_PER_1K.
 * Set those to this model's prices when it changes.
 */
export const TEXT_MODEL = "gpt-5.4-mini";

type ApiError = { status?: unknown; code?: unknown; message?: unknown };

const asApiError = (err: unknown): ApiError | null =>
  err !== null && typeof err === "object" && typeof (err as ApiError).status === "number" ? (err as ApiError) : null;

/**
 * True when the AI service refused the request because it does not offer the
 * model: retired, renamed or never supported. Asking again cannot work, so
 * callers stop instead of retrying.
 */
export function isModelUnavailable(err: unknown): boolean {
  const e = asApiError(err);
  if (!e || (e.status !== 400 && e.status !== 404)) return false;
  if (e.code === "UNSUPPORTED_MODEL" || e.code === "model_not_found") return true;
  return (
    typeof e.message === "string" &&
    /\bmodel\b.*\b(not supported|not found|does not exist|deprecated|retired|shut ?down)\b/i.test(e.message)
  );
}

/**
 * One line for the log. The AI service's own errors carry a status and a
 * message, and their stack trace says nothing useful, so they are cut to
 * "400 UNSUPPORTED_MODEL: Model 'x' is not supported." Anything else (a bug
 * of ours) keeps its stack.
 */
export function describeAiError(err: unknown): string {
  const e = asApiError(err);
  if (!e) return err instanceof Error ? (err.stack ?? err.message) : String(err);
  const code = typeof e.code === "string" && e.code ? ` ${e.code}` : "";
  const message = typeof e.message === "string" ? e.message.replace(/^\d{3}\s+/, "") : "";
  return `${String(e.status)}${code}: ${message}`.trim();
}
