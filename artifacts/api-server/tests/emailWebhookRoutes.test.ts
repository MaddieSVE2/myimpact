import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../src/app.js";

describe("email webhook routes", () => {
  it("no longer exposes the retired inbound-forwarding endpoint", async () => {
    const response = await request(app)
      .post("/api/email/forward-inbound")
      .send({ type: "email.received", data: { email_id: "retired-endpoint-test" } });

    expect(response.status).toBe(404);
  });

  it("retains the delivery-status and member-reply webhook", async () => {
    // Missing signature headers stop processing before any email or DB work.
    const response = await request(app)
      .post("/api/email/resend-webhook")
      .send({ type: "email.received" });

    expect([400, 503]).toContain(response.status);
  });
});
