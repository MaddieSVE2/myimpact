import { describe, it, expect, beforeEach, vi } from "vitest";

// Sidekick's voice when the AI service stops offering a model. OpenAI
// retires gpt-audio on 20 January 2027 and gpt-4o-mini-transcribe and
// whisper-1 on 26 February 2027; the service then refuses them.
const audio = vi.hoisted(() => ({ speechToText: vi.fn(), textToSpeech: vi.fn() }));
vi.mock("@workspace/integrations-openai-ai-server/audio", () => audio);

import {
  SPEECH_MODELS,
  TRANSCRIBE_MODELS,
  forgetRefusedModels,
  modelsToTry,
  withModelFallback,
} from "../src/lib/aiModels.js";
import { MAX_TRANSCRIBE_ANSWERS, speakText, transcribeClip } from "../src/lib/voiceModels.js";
import { checkAiModels, summariseModelChecks, type ModelProbes } from "../src/lib/aiModelCheck.js";

const apiError = (status: number, message: string, code?: string) =>
  Object.assign(new Error(`${status} ${message}`), { status, code });
const refusal = (model: string) => apiError(400, `Model '${model}' is not supported.`, "UNSUPPORTED_MODEL");
/** A stand-in for the AI service that refuses the named models. */
const refusing =
  <T>(refused: string[], answer: T) =>
  async (model: string): Promise<T> => {
    if (refused.includes(model)) throw refusal(model);
    return answer;
  };

const clip = Buffer.from("clip");
let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  forgetRefusedModels();
  audio.speechToText.mockReset();
  audio.textToSpeech.mockReset();
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
  errors.mockClear();
});

describe("withModelFallback", () => {
  it("uses the first model while the service offers it", async () => {
    const call = vi.fn(refusing([], "done"));
    expect(await withModelFallback(["a", "b"], call)).toEqual({ value: "done", model: "a" });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("moves to the next model when the first is refused, and does not ask the refused one again", async () => {
    const call = vi.fn(refusing(["a"], "done"));
    expect(await withModelFallback(["a", "b"], call)).toEqual({ value: "done", model: "b" });
    expect(await withModelFallback(["a", "b"], call)).toEqual({ value: "done", model: "b" });
    expect(call.mock.calls.map(([model]) => model)).toEqual(["a", "b", "b"]);
    expect(modelsToTry(["a", "b"])).toEqual(["b"]);
    // The refusal is logged once, on one line.
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toContain("a is not offered");
    expect(String(errors.mock.calls[0][0])).not.toContain("\n");
  });

  it("throws any other failure without trying another model", async () => {
    const call = vi.fn(async () => {
      throw apiError(500, "Upstream error");
    });
    await expect(withModelFallback(["a", "b"], call)).rejects.toThrow(/Upstream error/);
    expect(call).toHaveBeenCalledTimes(1);
    expect(modelsToTry(["a", "b"])).toEqual(["a", "b"]);
  });

  it("throws the refusal when every model is refused, and asks them all again next time", async () => {
    const call = vi.fn(refusing(["a", "b"], "done"));
    await expect(withModelFallback(["a", "b"], call)).rejects.toThrow(/not supported/);
    expect(modelsToTry(["a", "b"])).toEqual(["a", "b"]);
  });
});

describe("read aloud", () => {
  const sound = Buffer.from("mp3");

  it("asks for the current model first", async () => {
    audio.textToSpeech.mockResolvedValue(sound);
    expect(await speakText("Hello", "alloy", "mp3", "British accent")).toEqual({ audio: sound, model: SPEECH_MODELS[0] });
    expect(audio.textToSpeech).toHaveBeenCalledWith("Hello", "alloy", "mp3", "British accent", SPEECH_MODELS[0]);
  });

  it("carries on with the replacement once gpt-audio is retired", async () => {
    audio.textToSpeech.mockImplementation((_t, _v, _f, _i, model: string) => refusing(["gpt-audio"], sound)(model));
    expect((await speakText("Hello", "alloy", "mp3")).model).toBe("gpt-audio-1.5");
    expect((await speakText("Again", "alloy", "mp3")).model).toBe("gpt-audio-1.5");
    expect(audio.textToSpeech).toHaveBeenCalledTimes(3);
  });

  it("fails when the model answers with no audio", async () => {
    audio.textToSpeech.mockResolvedValue(Buffer.alloc(0));
    await expect(speakText("Hello", "alloy", "mp3")).rejects.toThrow(/returned no audio/);
  });
});

describe("voice notes", () => {
  const modelsAsked = () => audio.speechToText.mock.calls.map((call) => call[2]);

  it("asks one model when it hears the words", async () => {
    audio.speechToText.mockResolvedValue("  hello there ");
    const result = await transcribeClip(clip, "wav");
    expect(result.transcript).toBe("hello there");
    expect(result.model).toBe(TRANSCRIBE_MODELS[0]);
    expect(modelsAsked()).toEqual([TRANSCRIBE_MODELS[0]]);
  });

  it("asks a second model when the first hears nothing", async () => {
    audio.speechToText.mockResolvedValueOnce("").mockResolvedValueOnce("hello");
    const result = await transcribeClip(clip, "wav");
    expect(result).toMatchObject({ transcript: "hello", model: "whisper-1" });
    expect(result.attempts.map((a) => a.outcome)).toEqual(["empty", "transcript"]);
  });

  it("asks a second model when the first fails, and stops after two answers", async () => {
    audio.speechToText.mockRejectedValueOnce(apiError(500, "Upstream error")).mockResolvedValue("");
    const result = await transcribeClip(clip, "wav");
    expect(result.transcript).toBe("");
    expect(audio.speechToText).toHaveBeenCalledTimes(MAX_TRANSCRIBE_ANSWERS);
    expect(result.attempts.map((a) => a.outcome)).toEqual(["error", "empty"]);
    expect(result.attempts[0].detail).toBe("500: Upstream error");
  });

  it("carries on with the replacement once both current models are retired", async () => {
    audio.speechToText.mockImplementation((_b, _f, model: string) =>
      refusing(["gpt-4o-mini-transcribe", "whisper-1"], "hello")(model),
    );
    const first = await transcribeClip(clip, "wav");
    expect(first).toMatchObject({ transcript: "hello", model: "gpt-transcribe" });
    expect(first.attempts.map((a) => a.outcome)).toEqual(["refused", "refused", "transcript"]);

    // The retired models are not asked again.
    audio.speechToText.mockClear();
    expect((await transcribeClip(clip, "wav")).model).toBe("gpt-transcribe");
    expect(modelsAsked()).toEqual(["gpt-transcribe"]);
  });

  it("comes back empty, without throwing, when no model is offered", async () => {
    audio.speechToText.mockImplementation((_b, _f, model: string) => refusing([...TRANSCRIBE_MODELS], "x")(model));
    const result = await transcribeClip(clip, "wav");
    expect(result.transcript).toBe("");
    expect(result.attempts.map((a) => a.outcome)).toEqual(["refused", "refused", "refused"]);
  });
});

describe("the model check", () => {
  const probes = (refused: string[], broken: string[] = []): ModelProbes => {
    const probe = async (model: string) => {
      if (refused.includes(model)) throw refusal(model);
      if (broken.includes(model)) throw apiError(500, "Upstream error");
    };
    return { text: probe, "read aloud": probe, "voice notes": probe };
  };

  it("passes when every feature has a model, and warns where there is no fallback", async () => {
    const summary = summariseModelChecks(await checkAiModels(probes(["gpt-audio-1.5", "whisper-1"])));
    expect(summary.ok).toBe(true);
    expect(summary.lines).toContain("  WARNING: only gpt-audio is offered. When it is retired, read aloud stops.");
    expect(summary.lines).toContain("  OK: voice notes uses gpt-4o-mini-transcribe.");
    expect(summary.lines.at(-1)).toBe("EVERY FEATURE HAS A MODEL");
  });

  it("fails when a feature has no model the service offers", async () => {
    const checks = await checkAiModels(probes([...SPEECH_MODELS]));
    expect(checks.filter((c) => c.use === "read aloud").map((c) => c.result)).toEqual(["refused", "refused"]);
    const summary = summariseModelChecks(checks);
    expect(summary.ok).toBe(false);
    expect(summary.lines).toContain("  FAIL: no model for read aloud is offered, so it does not work.");
    expect(summary.lines.at(-1)).toBe("A FEATURE HAS NO MODEL");
  });

  it("reports a failure that is not a refusal as an error", async () => {
    const checks = await checkAiModels(probes([], ["gpt-transcribe"]));
    expect(checks.find((c) => c.model === "gpt-transcribe")).toMatchObject({ result: "error", detail: "500: Upstream error" });
  });
});
