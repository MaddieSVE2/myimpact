import { Router, type IRouter } from "express";
import healthRouter from "./health";
import cspReportRouter from "./csp-report";
import impactRouter from "./impact";
import sidekickRouter from "./sidekick";
import customActivityRouter from "./custom-activity";
import reflectionPromptsRouter from "./reflection-prompts";
import localCharitiesRouter from "./local-charities";
import authRouter from "./auth";
import ssoRouter from "./sso";
import orgRouter from "./org";
import orgMatchRouter from "./org-match";
import orgSsoRouter from "./org-sso";
import orgShareRouter from "./org-share";
import orgAdminRouter from "./org-admin";
import orgSurveysRouter from "./org-surveys";
import orgPromptsRouter from "./org-prompts";
import orgGroupsRouter from "./org-groups";
import orgDeactivationRouter from "./org-deactivation";
import orgV1Router from "./org-v1";
import journalRouter from "./journal";
import profileRouter from "./profile";
import adminRouter from "./admin";
import adminOrgMigrationRouter from "./admin-org-migration";
import adminEmailLogRouter from "./admin-email-log";
import adminRevalueRouter from "./admin-revalue";
import adminCustomValuesRouter from "./admin-custom-values";
import adminViewOrgRouter from "./admin-view-org";
import contactRouter from "./contact";
import feedbackRouter from "./feedback";
import inviteRouter from "./invite";
import publicProfileRouter from "./public-profile";
import attachmentsRouter from "./attachments";
import calendarRouter from "./calendar";
import challengesRouter from "./challenges";
import billingRouter from "./billing";
import analyticsRouter from "./analytics";
import testOnlyRouter from "./test-only";
import pushRouter from "./push";
import scheduledJobsRouter from "./scheduled-jobs";
import { viewAsOrgGuard } from "../lib/viewAsOrg.js";

const router: IRouter = Router();

// First, so nothing can be changed while a super user views an organisation.
router.use(viewAsOrgGuard);

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/auth/sso", ssoRouter);
router.use("/impact", impactRouter);
router.use("/sidekick", sidekickRouter);
router.use("/custom-activity", customActivityRouter);
router.use("/reflection", reflectionPromptsRouter);
router.use("/local-charities", localCharitiesRouter);
router.use("/org", orgRouter);
router.use("/org", orgMatchRouter);
router.use("/org", orgSsoRouter);
router.use("/org", orgAdminRouter);
router.use("/org", orgSurveysRouter);
router.use("/org", orgPromptsRouter);
router.use("/org", orgGroupsRouter);
router.use("/org", orgDeactivationRouter);
router.use("/org-share", orgShareRouter);
router.use("/v1/org", orgV1Router);
router.use("/journal", journalRouter);
router.use("/profile", profileRouter);
router.use("/admin", adminRouter);
router.use("/admin", adminOrgMigrationRouter);
router.use("/admin", adminEmailLogRouter);
router.use("/admin", adminRevalueRouter);
router.use("/admin", adminCustomValuesRouter);
router.use("/admin", adminViewOrgRouter);
router.use("/contact", contactRouter);
router.use("/feedback", feedbackRouter);
router.use("/user/invite", inviteRouter);
router.use("/public-profile", publicProfileRouter);
router.use("/attachments", attachmentsRouter);
router.use("/calendar", calendarRouter);
router.use("/challenges", challengesRouter);
router.use("/billing", billingRouter);
router.use("/analytics", analyticsRouter);
router.use("/push", pushRouter);
router.use(cspReportRouter);
router.use(scheduledJobsRouter);

// Test-only endpoints are mounted unconditionally; the router itself
// returns 404 for every request unless E2E_TEST_MODE=1 is set, and always
// in a live deployment (lib/e2eTestMode.ts).
router.use("/test", testOnlyRouter);

export default router;
