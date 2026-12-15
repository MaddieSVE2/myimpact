import { Router, type IRouter } from "express";
import { db, organisationsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { authenticate, type AuthenticatedRequest } from "../middleware/authenticate.js";
import { recordAuditEvent } from "../lib/auditLog.js";
import { endOrgView, isSuperUserEmail, startOrgView } from "../lib/viewAsOrg.js";

/** Starting and ending a super user's view of an organisation (lib/viewAsOrg.ts). Mounted at /admin. */
const router: IRouter = Router();

/** Whether the signed-in admin may view organisations, so the admin page knows to offer it. */
router.get("/view-org", authenticate, async (req: AuthenticatedRequest, res) => {
  res.json({ allowed: isSuperUserEmail(req.user!.email) });
});

router.post("/view-org", authenticate, async (req: AuthenticatedRequest, res) => {
  const user = req.user!;
  if (!isSuperUserEmail(user.email)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const orgId = (req.body as { orgId?: unknown } | undefined)?.orgId;
  const org = typeof orgId === "string" && orgId
    ? await db.query.organisationsTable.findFirst({
        where: eq(organisationsTable.id, orgId),
        columns: { id: true, name: true, revokedAt: true },
      })
    : undefined;
  if (!org) {
    res.status(404).json({ error: "Organisation not found" });
    return;
  }
  if (org.revokedAt) {
    res.status(409).json({ error: "This organisation's access has been revoked, so its pages are closed. Use Export data instead." });
    return;
  }
  await recordAuditEvent({
    userId: user.id,
    userEmail: user.email,
    action: "org_view_started",
    req,
    metadata: { orgId: org.id, orgName: org.name },
  });
  startOrgView(res, user.id, org.id);
  res.json({ ok: true, org: { id: org.id, name: org.name } });
});

router.delete("/view-org", authenticate, async (req: AuthenticatedRequest, res) => {
  if (req.viewedOrgId) {
    await recordAuditEvent({
      userId: req.user!.id,
      userEmail: req.user!.email,
      action: "org_view_ended",
      req,
      metadata: { orgId: req.viewedOrgId },
    });
  }
  endOrgView(res);
  res.json({ ok: true });
});

export default router;
