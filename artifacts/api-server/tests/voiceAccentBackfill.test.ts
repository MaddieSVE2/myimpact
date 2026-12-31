import { describe, it, expect, beforeEach, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

// "Standard" (stored as 'neutral') is a choice people make in Settings. The
// start-up task used to set every 'neutral' user back to 'british' on each
// start, which undid that choice at every restart.
const executed = vi.hoisted(() => [] as unknown[]);
vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (statement: unknown) => {
      executed.push(statement);
      return { rowCount: 0 };
    }),
  },
}));

import { runVoiceAccentBackfill } from "../src/lib/voiceAccentBackfill.js";

const text = (statement: unknown) => new PgDialect().sqlToQuery(statement as SQL).sql;

beforeEach(() => {
  executed.length = 0;
});

describe("the accent start-up task", () => {
  it("only sets the column default", async () => {
    await runVoiceAccentBackfill();
    expect(executed.map(text)).toEqual(["ALTER TABLE users ALTER COLUMN voice_accent SET DEFAULT 'british'"]);
  });

  it("changes no user's accent", async () => {
    await runVoiceAccentBackfill();
    for (const statement of executed.map(text)) expect(statement).not.toMatch(/\bUPDATE\b/i);
  });
});
