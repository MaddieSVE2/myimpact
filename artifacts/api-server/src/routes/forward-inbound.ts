import express, { type Request, type Response } from "express";
import { Resend } from "resend";
import { getUncachableResendClient } from "../lib/resend.js";
import { forwardReceivedEmail } from "../lib/inboundForward.js";
import { logInbound } from "../lib/inboundLog.js";

export const forwardInboundRawParser = express.raw({ type: "application/json", limit: "1mb" });

export async function forwardInboundHandler(req: Request, res: Response): Promise<void> {
  // This secret belongs to THIS new webhook, not the delivery-status webhook.
  const secret = process.env.RESEND_INBOUND_FORWARD_WEBHOOK_SECRET;
  if (!secret) {
    res.status(503).json({ error: "Inbound forwarding webhook not configured" });
    return;
  }
  if (!Buffer.isBuffer(req.body)) {
    res.status(400).json({ error: "Expected raw JSON" });
    return;
  }
  let event;
  try {
    event = new Resend().webhooks.verify({
      payload: req.body.toString("utf8"),
      headers: {
        id: req.header("svix-id") ?? "",
        timestamp: req.header("svix-timestamp") ?? "",
        signature: req.header("svix-signature") ?? "",
      },
      webhookSecret: secret,
    });
  } catch {
    res.status(401).json({ error: "Invalid webhook signature" });
    return;
  }
  if (event.type !== "email.received") {
    res.json({ ok: true, ignored: true });
    return;
  }
  const emailId = event.data?.email_id;
  const eventId = req.header("svix-id") ?? "";
  if (!emailId || typeof emailId !== "string") {
    res.status(400).json({ error: "Missing inbound email ID" });
    return;
  }
  try {
    const { client } = await getUncachableResendClient("internal");
    await forwardReceivedEmail(client, emailId, eventId);
    res.json({ ok: true });
  } catch (error) {
    logInbound("error", "Inbound forwarding webhook processing failed", { eventId, emailId, error: error instanceof Error ? error.message : String(error) });
    res.status(503).json({ error: "Inbound forwarding failed; retry delivery" });
  }
}