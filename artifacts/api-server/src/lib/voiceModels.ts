/**
 * Sidekick's two voice calls, each made with the first model the AI service
 * offers from the lists in aiModels.ts.
 */
import { speechToText, textToSpeech } from "@workspace/integrations-openai-ai-server/audio";
import {
  SPEECH_MODELS,
  TRANSCRIBE_MODELS,
  describeAiError,
  isModelUnavailable,
  modelsToTry,
  noteModelRefused,
  withModelFallback,
} from "./aiModels.js";

/**
 * How many models may answer for one clip. A second one is asked when the
 * first hears nothing or fails. Models the service refuses do not count.
 */
export const MAX_TRANSCRIBE_ANSWERS = 2;

export interface TranscribeAttempt {
  model: string;
  outcome: "transcript" | "empty" | "refused" | "error";
  /** One line about the failure, for the log. */
  detail?: string;
}

export interface TranscribeResult {
  /** Empty when no model produced one. */
  transcript: string;
  /** The last model asked. */
  model: string;
  attempts: TranscribeAttempt[];
}

/** Turn a clip into text. Never throws: a failed clip comes back with an empty transcript. */
export async function transcribeClip(buffer: Buffer, format: "wav" | "mp3"): Promise<TranscribeResult> {
  const attempts: TranscribeAttempt[] = [];
  let model = "";
  let answers = 0;

  for (const candidate of modelsToTry(TRANSCRIBE_MODELS)) {
    if (answers >= MAX_TRANSCRIBE_ANSWERS) break;
    model = candidate;
    try {
      const transcript = ((await speechToText(buffer, format, candidate)) ?? "").trim();
      answers++;
      if (transcript) {
        attempts.push({ model: candidate, outcome: "transcript" });
        return { transcript, model: candidate, attempts };
      }
      attempts.push({ model: candidate, outcome: "empty" });
    } catch (err) {
      if (isModelUnavailable(err)) {
        noteModelRefused(candidate, err);
        attempts.push({ model: candidate, outcome: "refused", detail: describeAiError(err) });
        continue;
      }
      answers++;
      attempts.push({ model: candidate, outcome: "error", detail: describeAiError(err) });
    }
  }

  return { transcript: "", model, attempts };
}

type SpeechArgs = Parameters<typeof textToSpeech>;

/** Turn text into spoken audio. Throws when no model offers it or the audio comes back empty. */
export async function speakText(
  text: string,
  voice: SpeechArgs[1],
  format: SpeechArgs[2],
  voiceInstruction?: string,
): Promise<{ audio: Buffer; model: string }> {
  const { value: audio, model } = await withModelFallback(SPEECH_MODELS, (candidate) =>
    textToSpeech(text, voice, format, voiceInstruction, candidate),
  );
  if (audio.length === 0) throw new Error(`The speech model ${model} returned no audio`);
  return { audio, model };
}
