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

/**
 * The voice models, each list in the order it is tried. The first one the AI
 * service offers is used; one it refuses is skipped until the server
 * restarts (see withModelFallback). So a retirement moves voice on to the
 * next name by itself, as long as Replit's AI service offers that name.
 *
 * Read aloud: OpenAI retires gpt-audio on 20 January 2027 and names
 * gpt-audio-1.5 as its replacement.
 */
export const SPEECH_MODELS: readonly string[] = ["gpt-audio", "gpt-audio-1.5"];

/**
 * Voice notes to text: OpenAI retires gpt-4o-mini-transcribe and whisper-1
 * on 26 February 2027 and names gpt-transcribe as their replacement.
 * whisper-1 is second because it has long been the second opinion when the
 * first model hears nothing in a clip that is not silent.
 *
 * Which of these Replit's AI service offers today is not documented:
 * `pnpm --filter @workspace/api-server run ai:check-models` asks it.
 */
export const TRANSCRIBE_MODELS: readonly string[] = ["gpt-4o-mini-transcribe", "whisper-1", "gpt-transcribe"];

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

/** Models the AI service has refused since this server started. */
const refused = new Set<string>();

/** The models of a list still worth asking, in order: all of them if every one was refused. */
export function modelsToTry(models: readonly string[]): string[] {
  const open = models.filter((model) => !refused.has(model));
  return open.length > 0 ? open : [...models];
}

/** Remember that the AI service does not offer a model. Logged once per model. */
export function noteModelRefused(model: string, err: unknown): void {
  if (refused.has(model)) return;
  refused.add(model);
  console.error(
    `[ai-models] ${model} is not offered by the AI service; skipping it until the server restarts (${describeAiError(err)})`,
  );
}

/** For tests. */
export function forgetRefusedModels(): void {
  refused.clear();
}

/**
 * Run a call with the first model of the list that the AI service offers.
 * Only a "model not offered" refusal moves on to the next name: any other
 * failure is thrown as it is.
 */
export async function withModelFallback<T>(
  models: readonly string[],
  call: (model: string) => Promise<T>,
): Promise<{ value: T; model: string }> {
  let lastRefusal: unknown;
  for (const model of modelsToTry(models)) {
    try {
      return { value: await call(model), model };
    } catch (err) {
      if (!isModelUnavailable(err)) throw err;
      noteModelRefused(model, err);
      lastRefusal = err;
    }
  }
  throw lastRefusal;
}
