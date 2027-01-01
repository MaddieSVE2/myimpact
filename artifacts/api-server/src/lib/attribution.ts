/**
 * Attribution: an activity done with other people is not all the member's
 * doing, so its activity value is shared equally between everyone who took
 * part. Each activity line carries `othersCount`, the number of OTHER people
 * (0 or absent = alone), and the member keeps 1 / (1 + othersCount) of the
 * line's activity value.
 *
 * Only the activity value is shared. The hours are the member's own, so time
 * contributed and personal growth stay whole, and donations are untouched.
 * Entries saved before the question existed have no `othersCount` and keep
 * their value.
 *
 * The web app keeps the same rule in
 * artifacts/my-impact/src/lib/attribution.ts (a test checks they match).
 */

/** The most other people one activity line can name. */
export const MAX_OTHERS = 10_000;

/** Other people who took part, read from an activity line or a saved breakdown. 0 = alone. */
export function othersCountOf(line: unknown): number {
  if (!line || typeof line !== "object") return 0;
  const n = Number((line as { othersCount?: unknown }).othersCount);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), MAX_OTHERS) : 0;
}

/** The member's share of an activity's value with this many other people. */
export function attributionShare(othersCount: number): number {
  return 1 / (1 + othersCountOf({ othersCount }));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * A line's activity value after sharing, with the fields a saved breakdown
 * keeps so the sharing can be shown and redone: `othersCount` and the value
 * before sharing. A line done alone gets neither field.
 */
export function sharedValue(
  fullValue: number,
  line: unknown,
): { impactValue: number; othersCount?: number; fullImpactValue?: number } {
  const othersCount = othersCountOf(line);
  if (othersCount === 0) return { impactValue: round2(fullValue) };
  return {
    impactValue: round2(fullValue * attributionShare(othersCount)),
    othersCount,
    fullImpactValue: round2(fullValue),
  };
}

/** `{ othersCount }` to spread into a stored activity line, or nothing when alone. */
export function othersField(line: unknown): { othersCount?: number } {
  const othersCount = othersCountOf(line);
  return othersCount > 0 ? { othersCount } : {};
}

/**
 * Parsed request lines with each raw line's answer put back. The request
 * schemas drop fields they do not list, and `othersCount` is one of them.
 */
export function withOthersCount<T extends object>(parsed: readonly T[], raw: unknown): Array<T & { othersCount?: number }> {
  const rawLines = Array.isArray(raw) ? raw : [];
  return parsed.map((line, i) => ({ ...line, ...othersField(rawLines[i]) }));
}

/** The line with this answer: `othersCount` set, or taken off when alone. */
export function withOthers<T extends object>(line: T, othersCount: number): T & { othersCount?: number } {
  const { othersCount: _previous, ...rest } = line as T & { othersCount?: unknown };
  return { ...(rest as T), ...othersField({ othersCount }) };
}
