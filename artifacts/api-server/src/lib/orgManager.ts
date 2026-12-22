import type { Response } from "express";
import { db, organisationsTable, orgMembersTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import type { AuthenticatedRequest } from "../middleware/authenticate.js";
import { REVOKED_ORG_MESSAGE } from "./orgSharing.js";
import { viewedMembership } from "./viewAsOrg.js";
import { DEMO_SIGN_IN_BLOCKED_MESSAGE, isDemoPersonaEmail } from "./demoAccounts.js";

/**
 * Stops a shared demo sign-in doing something that reaches outside the demo:
 * emailing an address, creating a key for the API, or pointing the server at
 * a URL. Anyone can use those sign-ins, so these would otherwise be open to
 * the public. Sends the 403 and returns true when refused, so callers
 * `return` straight away. An admin viewing an organisation is not affected.
 */
export function refusedForDemoSignIn(req: AuthenticatedRequest, res: Response): boolean {
  if (!isDemoPersonaEmail(req.user!.email)) return false;
  res.status(403).json({ error: DEMO_SIGN_IN_BLOCKED_MESSAGE, code: "demo_sign_in" });
  return true;
}

/**
 * The signed-in user's active membership when they manage an organisation
 * that hasn't been revoked. Otherwise sends the 404/403 and returns null, so
 * callers `return` straight away.
 */
export async function requireOrgManager(req: AuthenticatedRequest, res: Response) {
  const userId = req.user!.id;
  const membership = viewedMembership(req) ?? await db.query.orgMembersTable.findFirst({
    where: and(eq(orgMembersTable.userId, userId), eq(orgMembersTable.status, "active")),
  });
  if (!membership) {
    res.status(404).json({ error: "You are not a member of any organisation." });
    return null;
  }
  if (membership.role !== "manager") {
    res.status(403).json({ error: "Only organisation managers can perform this action." });
    return null;
  }
  const org = await db.query.organisationsTable.findFirst({
    where: eq(organisationsTable.id, membership.orgId),
    columns: { revokedAt: true },
  });
  if (org?.revokedAt) {
    res.status(403).json({ error: REVOKED_ORG_MESSAGE });
    return null;
  }
  return membership;
}
