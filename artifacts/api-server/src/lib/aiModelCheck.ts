/**
 * Asks the AI service, with one very small request per model, which of the
 * models in aiModels.ts it offers. Run from the command line with
 * `pnpm --filter @workspace/api-server run ai:check-models` (see
 * scripts/check-ai-models.ts). Replit's published list of models lags
 * behind what its service accepts, so asking is the only way to know.
 */
import { SPEECH_MODELS, TEXT_MODEL, TRANSCRIBE_MODELS, describeAiError, isModelUnavailable } from "./aiModels.js";

export type AiUse = "text" | "read aloud" | "voice notes";

export interface ModelCheck {
  use: AiUse;
  model: string;
  /** offered: it answered. refused: the service does not offer it. error: it failed some other way. */
  result: "offered" | "refused" | "error";
  detail?: string;
}

/** One small request to a model for each use. Each throws when the request fails. */
export type ModelProbes = Record<AiUse, (model: string) => Promise<void>>;

export const MODELS_BY_USE: ReadonlyArray<{ use: AiUse; models: readonly string[] }> = [
  { use: "text", models: [TEXT_MODEL] },
  { use: "read aloud", models: SPEECH_MODELS },
  { use: "voice notes", models: TRANSCRIBE_MODELS },
];

export async function checkAiModels(probes: ModelProbes): Promise<ModelCheck[]> {
  const checks: ModelCheck[] = [];
  for (const { use, models } of MODELS_BY_USE) {
    for (const model of models) {
      try {
        await probes[use](model);
        checks.push({ use, model, result: "offered" });
      } catch (err) {
        checks.push({
          use,
          model,
          result: isModelUnavailable(err) ? "refused" : "error",
          detail: describeAiError(err).split("\n")[0],
        });
      }
    }
  }
  return checks;
}

export interface ModelCheckSummary {
  /** False when a feature has no model the service offers. */
  ok: boolean;
  lines: string[];
}

/** What the checks mean for each feature, in plain lines. */
export function summariseModelChecks(checks: ModelCheck[]): ModelCheckSummary {
  const lines: string[] = [];
  let ok = true;

  for (const { use } of MODELS_BY_USE) {
    const mine = checks.filter((check) => check.use === use);
    lines.push(`${use}:`);
    for (const check of mine) {
      lines.push(`  ${check.result.padEnd(8)} ${check.model}${check.detail ? `  (${check.detail})` : ""}`);
    }
    const offered = mine.filter((check) => check.result === "offered");
    if (offered.length === 0) {
      ok = false;
      lines.push(`  FAIL: no model for ${use} is offered, so it does not work.`);
    } else if (offered.length === 1 && mine.length > 1) {
      lines.push(`  WARNING: only ${offered[0].model} is offered. When it is retired, ${use} stops.`);
    } else {
      lines.push(`  OK: ${use} uses ${offered[0].model}.`);
    }
    lines.push("");
  }

  lines.push(ok ? "EVERY FEATURE HAS A MODEL" : "A FEATURE HAS NO MODEL");
  return { ok, lines };
}
