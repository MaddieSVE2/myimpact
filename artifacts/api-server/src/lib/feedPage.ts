import { sql, type SQL } from "drizzle-orm";

export class FeedPageError extends Error {
  readonly status = 400;
}
/** Opaque keyset cursor. Timestamps retain PostgreSQL's microseconds. */
export function readPage(query: Record<string, unknown>) {
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new FeedPageError("Invalid page size");
  let cursor: string[] | undefined;
  if (query.cursor !== undefined) {
    try {
      cursor = JSON.parse(Buffer.from(String(query.cursor), "base64url").toString());
      if (!Array.isArray(cursor) || !cursor.length || cursor.some(v => typeof v !== "string" || v.length > 100)) throw new Error();
    } catch { throw new FeedPageError("Invalid cursor"); }
  }
  return { limit, cursor };
}

export function encodeCursor(values: string[]) {
  return Buffer.from(JSON.stringify(values)).toString("base64url");
}

export function beforeCursor(columns: SQL[], values?: string[]) {
  if (!values) return undefined;
  if (columns.length !== values.length) throw new FeedPageError("Invalid cursor");
  // All current feeds start with a timestamp. Validate without replacing the
  // original text: converting to JS Date would discard PostgreSQL microseconds.
  if (!/^\d{4}-\d{2}-\d{2}($|[ T])/.test(values[0]!) || !Number.isFinite(Date.parse(values[0]!))) {
    throw new FeedPageError("Invalid cursor");
  }
  return sql`(${sql.join(columns, sql`, `)}) < (${sql.join(values.map(v => sql`${v}`), sql`, `)})`;
}
