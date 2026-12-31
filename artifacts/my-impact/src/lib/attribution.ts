/**
 * Attribution: an activity done with other people has its activity value
 * shared equally between everyone who took part. Each activity line carries
 * `othersCount`, the number of OTHER people (0 or absent = alone), and the
 * member keeps 1 / (1 + othersCount) of the line's activity value. Hours are
 * the member's own and are not shared.
 *
 * No imports, so the API's tests can check this matches the server's rule
 * (artifacts/api-server/src/lib/attribution.ts), which is the one that
 * values what is saved.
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

/** `{ othersCount }` to spread into an activity line, or nothing when alone. */
export function othersField(line: unknown): { othersCount?: number } {
  const othersCount = othersCountOf(line);
  return othersCount > 0 ? { othersCount } : {};
}

/** The line with this answer: `othersCount` set, or taken off when alone. */
export function withOthers<T extends object>(line: T, othersCount: number): T & { othersCount?: number } {
  const { othersCount: _previous, ...rest } = line as T & { othersCount?: unknown };
  return { ...(rest as T), ...othersField({ othersCount }) };
}

/** "1 other person" / "3 other people". */
export function othersLabel(othersCount: number): string {
  const n = othersCountOf({ othersCount });
  return `${n.toLocaleString("en-GB")} other ${n === 1 ? "person" : "people"}`;
}

/** The member's share in words: "a quarter", "1/7". */
export function shareLabel(othersCount: number): string {
  const people = 1 + othersCountOf({ othersCount });
  if (people === 1) return "all";
  if (people === 2) return "half";
  if (people === 3) return "a third";
  if (people === 4) return "a quarter";
  return `1/${people.toLocaleString("en-GB")}`;
}
