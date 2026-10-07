---
name: Resend webhook signing secrets
description: Each Resend webhook endpoint has its own whsec_ signing secret; secrets are not interchangeable between endpoints/apps.
---

Each webhook endpoint created in the Resend dashboard has its own Svix signing secret (`whsec_...`). A secret copied from one endpoint (e.g. the sve-mailer app's webhook or My Impact's deliverability webhook) will NOT validate events delivered to a different endpoint URL.

**Why:** The owner initially pasted the sve-mailer endpoint's secret for the my-impact bounce webhook; signature verification would have rejected every real event.

**How to apply:** Register each new webhook URL independently and store its secret under a unique environment key. The existing delivery-status and member-reply endpoint uses `RESEND_WEBHOOK_SECRET` and requires raw body before express.json. Do not reuse another app's or endpoint's signing secret.
