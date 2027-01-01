/**
 * Answers a malformed request with 400 instead of a server error.
 *
 * Routes check a request's shape with a Zod schema's parse(), which throws
 * when a field is missing or of the wrong kind. Left alone, that reached the
 * fallback handler as an unknown error: the sender got "Internal server
 * error" and Sentry raised an issue, although nothing on the server was
 * wrong (1 January 2027, POST /api/impact/calculate without a description).
 * A body that is not valid JSON went the same way.
 *
 * Mounted in app.ts before Sentry's handler, so these are logged on one line
 * and not reported.
 */
import type { ErrorRequestHandler } from "express";

export interface BadRequestBody {
  error: string;
  /** The fields that were missing or wrong, e.g. "activities.0.quantity". Never their values. */
  fields?: string[];
}

interface ZodLikeIssue {
  path?: unknown;
}

/** A ZodError, whichever copy of the library threw it. */
function zodIssues(err: unknown): ZodLikeIssue[] | null {
  if (!err || typeof err !== "object") return null;
  const e = err as { name?: unknown; issues?: unknown };
  return e.name === "ZodError" && Array.isArray(e.issues) ? (e.issues as ZodLikeIssue[]) : null;
}

/** The 400 answer for `err`, or null when it is not the sender's mistake. */
export function badRequestBody(err: unknown): BadRequestBody | null {
  const issues = zodIssues(err);
  if (issues) {
    const fields = [
      ...new Set(
        issues.map((issue) =>
          Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.map(String).join(".") : "(request)",
        ),
      ),
    ];
    return { error: "Some of the details sent were missing or not in the expected form.", fields };
  }
  // express.json() on a body it cannot read.
  if ((err as { type?: unknown } | null)?.type === "entity.parse.failed") {
    return { error: "The request body is not valid JSON." };
  }
  return null;
}

/**
 * `body` with each of `defaults` filled in where the field is missing or
 * null. For a field a schema requires but nothing reads, so that leaving it
 * out is not an error. Anything that is not a plain object comes back as it
 * is, for the schema to refuse.
 */
export function withDefaults(body: unknown, defaults: Record<string, unknown>): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const filled: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const [key, value] of Object.entries(defaults)) {
    if (filled[key] === undefined || filled[key] === null) filled[key] = value;
  }
  return filled;
}

export const badRequestHandler: ErrorRequestHandler = (err, req, res, next) => {
  const body = res.headersSent ? null : badRequestBody(err);
  if (!body) {
    next(err);
    return;
  }
  console.warn(`[bad-request] ${req.method} ${req.path}: ${body.fields?.join(", ") ?? body.error}`);
  res.status(400).json(body);
};
