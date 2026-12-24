import { describe, it, expect, beforeEach, vi } from "vitest";

const create = vi.hoisted(() => vi.fn());
vi.mock("@workspace/integrations-openai-ai-server", () => ({
  openai: { chat: { completions: { create } } },
}));

import { TEXT_MODEL, describeAiError, isModelUnavailable } from "../src/lib/aiModels.js";
import { completeJson } from "../src/lib/aiJson.js";

/** An error shaped like the ones the AI service's client throws. */
const apiError = (status: number, message: string, code?: string) =>
  Object.assign(new Error(`${status} ${message}`), { status, code });

const retired = () => apiError(400, "Model 'gpt-5-mini' is not supported.", "UNSUPPORTED_MODEL");

describe("isModelUnavailable", () => {
  it("recognises the refusal Replit's AI service gives for a retired model", () => {
    expect(isModelUnavailable(retired())).toBe(true);
  });

  it("recognises OpenAI's own wording", () => {
    expect(isModelUnavailable(apiError(404, "The model `gpt-5-mini` does not exist", "model_not_found"))).toBe(true);
    expect(isModelUnavailable(apiError(404, "The model gpt-5-mini has been deprecated"))).toBe(true);
  });

  it("leaves every other failure to be retried", () => {
    expect(isModelUnavailable(apiError(400, "Unsupported parameter: 'reasoning_effort' is not supported with this model."))).toBe(false);
    expect(isModelUnavailable(apiError(429, "Rate limit reached for model"))).toBe(false);
    expect(isModelUnavailable(apiError(500, "The model is not supported right now"))).toBe(false);
    expect(isModelUnavailable(new Error("Model not supported"))).toBe(false);
    expect(isModelUnavailable(null)).toBe(false);
  });
});

describe("describeAiError", () => {
  it("cuts the AI service's errors to one line", () => {
    const line = describeAiError(retired());
    expect(line).toBe("400 UNSUPPORTED_MODEL: Model 'gpt-5-mini' is not supported.");
    expect(line).not.toContain("\n");
  });

  it("keeps the stack of anything else", () => {
    expect(describeAiError(new TypeError("places is not iterable"))).toContain("TypeError: places is not iterable\n");
    expect(describeAiError("plain")).toBe("plain");
  });
});

describe("completeJson", () => {
  const messages = [{ role: "user" as const, content: "hello" }];
  let errors: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    create.mockReset();
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
    errors.mockClear();
  });

  it("asks for the shared text model", async () => {
    create.mockResolvedValue({ choices: [{ message: { content: '{"ok":true}' } }] });
    expect(await completeJson(messages, 500)).toEqual({ ok: true });
    expect(create.mock.calls[0][0].model).toBe(TEXT_MODEL);
  });

  it("does not ask twice for a model the service does not offer", async () => {
    create.mockRejectedValue(retired());
    await expect(completeJson(messages, 500)).rejects.toThrow(/not supported/);
    expect(create).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]).toHaveLength(1);
    expect(String(errors.mock.calls[0][0])).not.toContain("\n");
  });

  it("still tries a second time after any other failure", async () => {
    create.mockRejectedValueOnce(apiError(500, "Upstream error")).mockResolvedValue({
      choices: [{ message: { content: '{"ok":true}' } }],
    });
    expect(await completeJson(messages, 500)).toEqual({ ok: true });
    expect(create).toHaveBeenCalledTimes(2);
  });
});
