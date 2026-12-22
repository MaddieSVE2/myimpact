import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import {
  isDemoOrg,
  isDemoOrSyntheticEmail,
  isDemoPersonaEmail,
  isSyntheticSeedEmail,
  notSyntheticSeedEmail,
} from "../src/lib/demoAccounts.js";

describe("isSyntheticSeedEmail", () => {
  it("matches every seeded university student, whatever the number", () => {
    expect(isSyntheticSeedEmail("uni-synth-u-001@myimpact-university.org")).toBe(true);
    expect(isSyntheticSeedEmail("uni-synth-u-10238@myimpact-university.org")).toBe(true);
    expect(isSyntheticSeedEmail("UNI-SYNTH-U-4096@MyImpact-University.org")).toBe(true);
  });

  it("matches the Demo Organisation's seeded survey respondents", () => {
    expect(isSyntheticSeedEmail("synth-member-050@demo-organisation.org")).toBe(true);
  });

  it("leaves real people and the demo sign-ins alone", () => {
    expect(isSyntheticSeedEmail("sam@example.com")).toBe(false);
    expect(isSyntheticSeedEmail("student@student.org")).toBe(false);
  });
});

describe("isDemoOrSyntheticEmail", () => {
  it("covers the shared demo sign-ins as well as seeded accounts", () => {
    expect(isDemoOrSyntheticEmail("university@university.org")).toBe(true);
    expect(isDemoOrSyntheticEmail("Student@Student.org")).toBe(true);
    expect(isDemoOrSyntheticEmail("uni-synth-u-10238@myimpact-university.org")).toBe(true);
  });

  it("never excludes a real address", () => {
    expect(isDemoOrSyntheticEmail("student@northfield.ac.uk")).toBe(false);
    expect(isDemoOrSyntheticEmail("demo@example.com")).toBe(false);
  });
});

describe("isDemoOrg", () => {
  it("names the two demo organisations and no other", () => {
    expect(isDemoOrg("demo-org-0000000000000")).toBe(true);
    expect(isDemoOrg("uni-org-0000000000000")).toBe(true);
    expect(isDemoOrg("org-1")).toBe(false);
    expect(isDemoOrg("")).toBe(false);
  });
});

describe("isDemoPersonaEmail", () => {
  it("matches the shared sign-ins, whatever the case or spacing", () => {
    expect(isDemoPersonaEmail("organisation@organisation.org")).toBe(true);
    expect(isDemoPersonaEmail("  Demo@Demo.org ")).toBe(true);
  });

  it("leaves real people and seeded accounts alone", () => {
    expect(isDemoPersonaEmail("sam@example.com")).toBe(false);
    expect(isDemoPersonaEmail("organisation@organisation.org.uk")).toBe(false);
    expect(isDemoPersonaEmail("uni-synth-u-001@myimpact-university.org")).toBe(false);
  });
});

describe("notSyntheticSeedEmail", () => {
  it("covers the same four patterns as isSyntheticSeedEmail", () => {
    const { sql: text } = new PgDialect().sqlToQuery(notSyntheticSeedEmail(sql.raw("email") as never));
    for (const pattern of ["'synth-member-%'", "'uni-synth-%'", "'%@demo-organisation.org'", "'%@myimpact-university.org'"]) {
      expect(text).toContain(pattern);
    }
    expect(text.trim().startsWith("NOT (")).toBe(true);
  });
});
