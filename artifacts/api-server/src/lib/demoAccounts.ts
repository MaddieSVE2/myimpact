/**
 * Demo personas and seeded accounts. None of these is a real inbox or a real
 * person's device, so every job that emails or nudges users filters them out.
 * The addresses sit on domains we do not own, which makes a stray send worse
 * than a bounce: it could reach a stranger.
 *
 * The shared sign-ins are public: anyone can use them without owning the
 * address. So the demo organisations are closed to real accounts, and the
 * shared sign-ins cannot do anything that reaches outside the demo.
 */
import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/** The two organisations the shared demo sign-ins belong to. */
export const DEMO_ORG_ID = "demo-org-0000000000000";
export const UNI_ORG_ID = "uni-org-0000000000000";

export function isDemoOrg(orgId: string): boolean {
  return orgId === DEMO_ORG_ID || orgId === UNI_ORG_ID;
}

export const DEMO_ORG_JOIN_MESSAGE =
  "This organisation is for demonstrations only, so it can't be joined. Please use your own organisation's invite code.";
export const DEMO_SIGN_IN_BLOCKED_MESSAGE =
  "This is switched off for the shared demo sign-ins, because it reaches outside the demo.";

// Shared sign-ins used in demos and screenshots. Mirror of PERSONA_ACCOUNTS in
// routes/auth.ts plus the seeded demo user.
const PERSONA_EMAILS = new Set<string>([
  "demo@demo.org",
  "volunteer@volunteer.org",
  "student@student.org",
  "carer@carer.org",
  "veteran@veteran.org",
  "apprentice@apprentice.org",
  "jobseeker@jobseeker.org",
  "organisation@organisation.org",
  "university@university.org",
]);

/**
 * Accounts created by scripts/seed-demo.ts to fill the demo organisations
 * (the Demo Organisation's survey respondents and My Impact University's
 * students). Matched by pattern, so the seed can add more without a list.
 */
export function isSyntheticSeedEmail(email: string): boolean {
  const e = email.toLowerCase();
  return (
    e.startsWith("synth-member-") ||
    e.startsWith("uni-synth-") ||
    e.endsWith("@demo-organisation.org") ||
    e.endsWith("@myimpact-university.org")
  );
}

/** True for the shared demo sign-ins (demo@demo.org and the rest), which anyone can use. */
export function isDemoPersonaEmail(email: string): boolean {
  return PERSONA_EMAILS.has(email.trim().toLowerCase());
}

/** The SQL form of `!isSyntheticSeedEmail(email)`, for counting and listing real accounts. */
export function notSyntheticSeedEmail(email: AnyColumn): SQL {
  return sql`NOT (
    lower(${email}) LIKE 'synth-member-%'
    OR lower(${email}) LIKE 'uni-synth-%'
    OR lower(${email}) LIKE '%@demo-organisation.org'
    OR lower(${email}) LIKE '%@myimpact-university.org'
  )`;
}

/** Demo personas and seeded accounts: never real inboxes, never emailed. */
export function isDemoOrSyntheticEmail(email: string): boolean {
  return PERSONA_EMAILS.has(email.toLowerCase()) || isSyntheticSeedEmail(email);
}
