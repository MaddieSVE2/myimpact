/**
 * "View as organisation": a super user looks inside any organisation and sees
 * what its managers see, without joining it.
 *
 *  - Nothing is added to org_members, so the super user is never in member
 *    lists, counts, challenges or emails, and nothing goes in the
 *    organisation's own audit log. Starting and stopping is recorded in our
 *    internal user_audit_log instead.
 *  - It is view-only. `viewAsOrgGuard` refuses every request that could
 *    change something while a view is open.
 *  - The open view is a signed cookie tied to the super user's own account.
 *    Access is checked again on every request, so taking an address off the
 *    list below ends it at once.
 *
 * Organisation routes look up the caller's membership; those that only read
 * use `viewedMembership(req) ?? <the normal lookup>`.
 */
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { AuthenticatedRequest } from "../middleware/authenticate.js";

/**
 * Deliberately separate from, and narrower than, the admin allowlist in
 * adminEmails.ts: being an admin does not give access to this.
 */
const SUPER_USER_EMAILS = ["maddie@socialvalueengine.com"];

export const VIEW_ORG_COOKIE = "mi_view_org";
const VIEW_ORG_HOURS = 8;
const TOKEN_PURPOSE = "view-org";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

export function isSuperUserEmail(email: string | null | undefined): boolean {
  return SUPER_USER_EMAILS.includes((email ?? "").trim().toLowerCase());
}

export function startOrgView(res: Response, userId: string, orgId: string): void {
  const token = jwt.sign({ purpose: TOKEN_PURPOSE, viewerId: userId, orgId }, process.env.SESSION_SECRET!, {
    expiresIn: `${VIEW_ORG_HOURS}h`,
  });
  // No maxAge: the browser keeps sending a token that has run out, so the
  // guard can say the view has ended instead of letting a page that still
  // shows that organisation save to the super user's own account.
  res.cookie(VIEW_ORG_COOKIE, token, cookieOptions);
}

export function endOrgView(res: Response): void {
  res.clearCookie(VIEW_ORG_COOKIE, cookieOptions);
}

function verified(token: unknown): Record<string, unknown> | null {
  const secret = process.env.SESSION_SECRET;
  if (!secret || typeof token !== "string") return null;
  try {
    const payload = jwt.verify(token, secret);
    return typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Changes that still work during a view: switching or ending it, and signing out. */
const ALWAYS_ALLOWED = new Set(["/admin/view-org", "/auth/logout"]);
/** Usage tracking, which is dropped so looking around doesn't count as the organisation's use. */
const TRACKING = new Set(["/analytics/track", "/admin/track"]);

export const VIEW_ONLY_MESSAGE = "You are viewing this organisation, so nothing can be changed. Stop viewing to make changes.";
export const VIEW_ENDED_MESSAGE = "Your view of the organisation has ended. Refresh the page before making changes.";

/** Runs before every API route. Does nothing unless the view cookie is present. */
export function viewAsOrgGuard(req: Request, res: Response, next: NextFunction): void {
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  const viewToken = cookies?.[VIEW_ORG_COOKIE];
  if (!viewToken) { next(); return; }

  const session = verified(cookies?.mi_session);
  const isSuperUser = typeof session?.id === "string" && isSuperUserEmail(session.email as string | undefined);
  if (!isSuperUser) {
    // Signed out, or someone else signed in on this browser.
    endOrgView(res);
    next();
    return;
  }

  const path = req.path.replace(/\/+$/, "").toLowerCase();
  const changesSomething = !READ_METHODS.has(req.method) && !ALWAYS_ALLOWED.has(path);

  const view = verified(viewToken);
  if (view?.purpose !== TOKEN_PURPOSE || view.viewerId !== session.id || typeof view.orgId !== "string") {
    endOrgView(res);
    if (changesSomething && !TRACKING.has(path)) {
      res.status(409).json({ error: VIEW_ENDED_MESSAGE });
      return;
    }
    next();
    return;
  }

  if (changesSomething) {
    if (TRACKING.has(path)) res.json({ ok: true });
    else res.status(403).json({ error: VIEW_ONLY_MESSAGE, viewOnly: true });
    return;
  }
  (req as AuthenticatedRequest).viewedOrgId = view.orgId;
  next();
}

export interface ViewedMembership {
  orgId: string;
  userId: string;
  role: "manager";
  status: "active";
  joinedAt: Date;
}

/**
 * A manager's membership of the organisation being viewed, or null when the
 * caller isn't viewing one. It exists only for this request.
 */
export function viewedMembership(req: AuthenticatedRequest): ViewedMembership | null {
  if (!req.viewedOrgId || !req.user || !isSuperUserEmail(req.user.email)) return null;
  return { orgId: req.viewedOrgId, userId: req.user.id, role: "manager", status: "active", joinedAt: new Date() };
}
