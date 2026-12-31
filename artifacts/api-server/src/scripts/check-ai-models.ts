/**
 * Asks Replit's AI service which of the models in lib/aiModels.ts it offers.
 *
 *   pnpm --filter @workspace/api-server run ai:check-models
 *
 * Run it in the Replit workspace Shell: it needs the AI integration, which
 * is not there on another machine. It makes one very small request per
 * model (a two-word reply, a two-word clip, one second of silence), changes
 * nothing, and exits 1 when a feature has no model the service offers.
 */
import { checkAiModels, summariseModelChecks } from "../lib/aiModelCheck.js";

/** One second of silence: 16 kHz, mono, 16-bit WAV. */
function silentWav(): Buffer {
  const dataBytes = 16000 * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, Buffer.alloc(dataBytes)]);
}

async function main(): Promise<void> {
  if (!process.env.AI_INTEGRATIONS_OPENAI_BASE_URL || !process.env.AI_INTEGRATIONS_OPENAI_API_KEY) {
    console.error("The AI integration is not available here. Run this in the Replit workspace Shell.");
    process.exitCode = 1;
    return;
  }
  // Loaded here because the client refuses to load without the integration.
  const { openai } = await import("@workspace/integrations-openai-ai-server");
  const { speechToText, textToSpeech } = await import("@workspace/integrations-openai-ai-server/audio");

  console.log("Asking the AI service about each model...\n");
  const checks = await checkAiModels({
    text: async (model) => {
      await openai.chat.completions.create({
        model,
        max_completion_tokens: 200,
        messages: [{ role: "user", content: "Reply with the word OK." }],
      });
    },
    "read aloud": async (model) => {
      const audio = await textToSpeech("Hello there.", "alloy", "mp3", undefined, model);
      if (audio.length === 0) throw new Error("it answered with no audio");
    },
    "voice notes": async (model) => {
      await speechToText(silentWav(), "wav", model);
    },
  });

  const summary = summariseModelChecks(checks);
  for (const line of summary.lines) console.log(line);
  if (!summary.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error("[check-ai-models] failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
