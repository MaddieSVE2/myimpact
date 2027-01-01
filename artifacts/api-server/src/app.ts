import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import router from "./routes";
import { createRateLimiter } from "./lib/rateLimiter.js";
import { billingWebhookHandler, billingWebhookRawParser } from "./routes/billing.js";
import { resendWebhookHandler, resendWebhookRawParser } from "./routes/resend-webhook.js";
import { Sentry, isSentryEnabled } from "./lib/sentry.js";
import { isTrustedInternalSsrRequest } from "./lib/internalSsrRequest.js";
import { FeedPageError } from "./lib/feedPage.js";
import { badRequestHandler } from "./lib/badRequest.js";

const app: Express = express();

// Don't announce the framework in every response.
app.disable("x-powered-by");

// Trust the first proxy hop so req.ip reflects the real client IP
// (used by rate limiters — prevents x-forwarded-for spoofing)
app.set("trust proxy", 1);

const explicitOrigins = (process.env.ALLOWED_ORIGINS ?? process.env.APP_URL ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const replitOrigin = process.env.REPLIT_DEV_DOMAIN
  ? `https://${process.env.REPLIT_DEV_DOMAIN}`
  : null;

const ALLOWED_ORIGINS = replitOrigin
  ? [...new Set([...explicitOrigins, replitOrigin])]
  : explicitOrigins;

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || ALLOWED_ORIGINS.includes(origin)) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
  })
);
// Stripe webhook MUST be registered BEFORE express.json() so the raw body
// is preserved for signature verification.
app.post("/api/billing/webhook", billingWebhookRawParser, billingWebhookHandler);
// Resend webhook (bounce/complaint/suppression events) — also needs the raw
// body for Svix signature verification.
app.post("/api/email/resend-webhook", resendWebhookRawParser, resendWebhookHandler);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Global per-IP rate limit: 200 requests per minute across all /api routes.
// This is a broad backstop; individual routes apply stricter limits.
// The e2e suite drives the whole app from a single IP and can legitimately
// exceed the backstop, so the limit is raised in test-only mode (the same
// flag that mounts the /api/test routes — never set in production).
const isE2ETestMode = process.env.E2E_TEST_MODE === "1";
const globalApiRateLimit = createRateLimiter({
  windowMs: 60 * 1000,
  max: isE2ETestMode ? 10_000 : 200,
  message: "Too many requests. Please slow down.",
  skip: isTrustedInternalSsrRequest,
});

app.use("/api", globalApiRateLimit, router);

// A malformed request is the sender's mistake: answer 400 here, before
// Sentry's handler, so it is not reported as a server error.
app.use(badRequestHandler);

if (isSentryEnabled()) {
  Sentry.setupExpressErrorHandler(app);
}

// Final fallback error handler — must come after Sentry's handler so that
// errors are reported before we send the 500 response.
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return;
  if (err instanceof FeedPageError) { res.status(400).json({ error: err.message }); return; }
  console.error("[unhandled-error]", err);
  res.status(500).json({ error: "Internal server error" });
});

export default app;
