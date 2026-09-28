import { createHmac } from "node:crypto";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { GetReceivingEmailResponseSuccess, Resend } from "resend";

const state = vi.hoisted(() => ({
  rows: new Map<string, { status: string }>(),
  send: vi.fn(),
  getEmail: vi.fn(),
  getAttachment: vi.fn(),
}));

vi.mock("@workspace/db", () => ({
  inboundForwardsTable: {
    emailId: { name: "email_id" }, destination: { name: "destination" },
    status: { name: "status" }, startedAt: { name: "started_at" },
  },
  db: {
    insert: () => ({
      values: (input: { emailId: string; destination: string }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const key = `${input.emailId}:${input.destination}`;
            if (state.rows.has(key)) return [];
            state.rows.set(key, { status: "processing" });
            return [{ emailId: input.emailId }];
          },
        }),
      }),
    }),
    update: () => ({
      set: (values: { status: string }) => ({
        where: () => ({
          // The initial attempt has no reclaim; subsequent rows are sent.
          returning: async () => [],
          then: (resolve: (value: unknown) => void) => {
            for (const row of state.rows.values()) row.status = values.status;
            resolve(undefined);
          },
        }),
      }),
    }),
    select: () => ({
      from: () => ({
        where: async () => [{ status: [...state.rows.values()][0]?.status }],
      }),
    }),
  },
}));

vi.mock("../src/lib/resend.js", () => ({
  getUncachableResendClient: async () => ({ client: {
    emails: {
      receiving: { get: state.getEmail, attachments: { get: state.getAttachment } },
      send: state.send,
    },
  } }),
}));

const { destinationsFor, forwardedBody, forwardReceivedEmail } = await import("../src/lib/inboundForward.js");
const { forwardInboundHandler, forwardInboundRawParser } = await import("../src/routes/forward-inbound.js");

const originalSecret = process.env.RESEND_INBOUND_FORWARD_WEBHOOK_SECRET;
const secret = `whsec_${Buffer.from("test-forward-signing-secret-123456789").toString("base64")}`;

function email(overrides: Partial<GetReceivingEmailResponseSuccess> = {}): GetReceivingEmailResponseSuccess {
  return {
    id: "inbound-1", object: "email", from: "Jane Smith <external@example.com>",
    to: ["maddie@myimpact.uk"], cc: ["colleague@example.org"], bcc: [],
    subject: "Original subject", html: "<p>Hello <b>there</b></p>",
    text: "Hello there", attachments: [], headers: {}, created_at: new Date().toISOString(),
    reply_to: null, message_id: "msg-1",
    ...overrides,
  };
}

function app() {
  const server = express();
  server.post("/api/email/forward-inbound", forwardInboundRawParser, forwardInboundHandler);
  return server;
}

function signed(event: unknown) {
  const body = JSON.stringify(event);
  const id = "event-1";
  const timestamp = `${Math.floor(Date.now() / 1000)}`;
  const signature = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(`${id}.${timestamp}.${body}`).digest("base64");
  return request(app()).post("/api/email/forward-inbound")
    .set("Content-Type", "application/json")
    .set("svix-id", id).set("svix-timestamp", timestamp).set("svix-signature", `v1,${signature}`)
    .send(body);
}

beforeEach(() => {
  process.env.RESEND_INBOUND_FORWARD_WEBHOOK_SECRET = secret;
  state.rows.clear();
  vi.clearAllMocks();
  state.getEmail.mockResolvedValue({ data: email(), error: null });
  state.send.mockResolvedValue({ data: { id: "outgoing-1" }, error: null });
});
afterEach(() => {
  if (originalSecret === undefined) delete process.env.RESEND_INBOUND_FORWARD_WEBHOOK_SECRET;
  else process.env.RESEND_INBOUND_FORWARD_WEBHOOK_SECRET = originalSecret;
  vi.unstubAllGlobals();
});

describe("Resend inbound forwarding", () => {
  const individualRules = [
    ["maddie", "maddie"],
    ["jo", "jo"],
    ["ivan", "ivan"],
    ["lorna", "lorna"],
  ] as const;

  it("rejects invalid signatures before retrieving any email", async () => {
    const response = await request(app()).post("/api/email/forward-inbound")
      .set("Content-Type", "application/json").set("svix-id", "x")
      .set("svix-timestamp", `${Math.floor(Date.now() / 1000)}`)
      .set("svix-signature", "v1,invalid").send('{"type":"email.received"}');
    expect(response.status).toBe(401);
    expect(state.getEmail).not.toHaveBeenCalled();
  });

  it("acknowledges irrelevant events and unknown recipients without sending", async () => {
    expect((await signed({ type: "email.delivered", data: {} })).status).toBe(200);
    expect(state.getEmail).not.toHaveBeenCalled();
    state.getEmail.mockResolvedValue({ data: email({ to: ["unknown@myimpact.uk"] }), error: null });
    expect((await signed({ type: "email.received", data: { email_id: "inbound-1" } })).status).toBe(200);
    expect(state.send).not.toHaveBeenCalled();
  });

  it("re-sends from the mapped address with original Reply-To and both bodies", async () => {
    const event = { type: "email.received", data: { email_id: "inbound-1" } };
    expect((await signed(event)).status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    expect(state.send.mock.calls[0][0]).toMatchObject({
      from: "My Impact <maddie@myimpact.uk>",
      to: "maddie@socialvalueengine.com",
      replyTo: "external@example.com",
      subject: "Original subject",
      headers: { "X-MyImpact-Forwarded": "true" },
    });
    expect(state.send.mock.calls[0][0].html).toContain("<p>Hello <b>there</b></p>");
    expect(state.send.mock.calls[0][0].text).toContain("Hello there");
    expect(state.send.mock.calls[0][1]).toHaveProperty("idempotencyKey");
    expect((await signed(event)).status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
  });

  it.each(individualRules)("forwards %s to the matching mailbox", async (source, destination) => {
    state.getEmail.mockResolvedValue({
      data: email({ to: [`${source.toUpperCase()}@MYIMPACT.UK`] }), error: null,
    });
    const event = { type: "email.received", data: { email_id: "inbound-1" } };
    expect((await signed(event)).status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
    expect(state.send.mock.calls[0][0]).toMatchObject({
      from: `My Impact <${source}@myimpact.uk>`,
      to: `${destination}@socialvalueengine.com`,
      replyTo: "external@example.com",
      subject: "Original subject",
    });
    expect((await signed(event)).status).toBe(200);
    expect(state.send).toHaveBeenCalledOnce();
  });

  it("forwards hello to all four mailboxes once each with Reply-To and attachments on retry", async () => {
    state.getEmail.mockResolvedValue({ data: email({
      to: ["HELLO@MYIMPACT.UK", "hello@myimpact.uk", "jo@myimpact.uk"],
      attachments: [{
        id: "attachment-1", filename: "report.pdf", size: 3,
        content_type: "application/pdf", content_disposition: "attachment", content_id: "report-1",
      }],
    }), error: null });
    state.getAttachment.mockResolvedValue({ data: {
      filename: "report.pdf", size: 3, content_type: "application/pdf", content_id: "report-1",
      download_url: "https://example.com/attachment", expires_at: new Date().toISOString(),
    }, error: null });
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(Buffer.from("PDF"), { status: 200 })));
    const event = { type: "email.received", data: { email_id: "inbound-1" } };
    expect((await signed(event)).status).toBe(200);
    expect(state.send).toHaveBeenCalledTimes(4);
    const destinations = state.send.mock.calls.map(([payload]) => payload.to);
    expect(destinations).toEqual([
      "maddie@socialvalueengine.com", "jo@socialvalueengine.com",
      "ivan@socialvalueengine.com", "lorna@socialvalueengine.com",
    ]);
    for (const [payload] of state.send.mock.calls) {
      expect(payload).toMatchObject({
        from: "My Impact <hello@myimpact.uk>",
        replyTo: "external@example.com",
        subject: "Original subject",
        headers: { "X-MyImpact-Forwarded": "true" },
      });
      expect(payload.html).toContain("<p>Hello <b>there</b></p>");
      expect(payload.text).toContain("Hello there");
      expect(payload.attachments).toEqual([{
        filename: "report.pdf", contentType: "application/pdf",
        contentId: "report-1", content: Buffer.from("PDF"),
      }]);
    }
    expect(new Set(state.send.mock.calls.map(([, options]) => options.idempotencyKey)).size).toBe(4);
    expect((await signed(event)).status).toBe(200);
    expect(state.send).toHaveBeenCalledTimes(4);
  });

  it("preserves attachment filename, MIME type, content and inline ID", async () => {
    state.getEmail.mockResolvedValue({ data: email({ attachments: [{
      id: "attachment-1", filename: "report.pdf", size: 3,
      content_type: "application/pdf", content_disposition: "attachment", content_id: "report-1",
    }] }), error: null });
    state.getAttachment.mockResolvedValue({ data: {
      filename: "report.pdf", size: 3, content_type: "application/pdf", content_id: "report-1",
      download_url: "https://example.com/attachment", expires_at: new Date().toISOString(),
    }, error: null });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(Buffer.from("PDF"), { status: 200 })));
    expect((await signed({ type: "email.received", data: { email_id: "inbound-1" } })).status).toBe(200);
    expect(state.send.mock.calls[0][0].attachments).toEqual([{
      filename: "report.pdf", contentType: "application/pdf",
      contentId: "report-1", content: Buffer.from("PDF"),
    }]);
  });

  it("keeps plain-text-only emails plain and escapes untrusted sender in HTML", () => {
    const textBody = forwardedBody(email({ html: null, text: "Signed, Jane" }));
    expect(textBody).toEqual({ text: expect.stringContaining("Signed, Jane") });
    expect(forwardedBody(email({ from: 'Jane <jane@example.com><script>alert(1)</script>' })).html)
      .toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("skips loop markers and sender-to-destination loops", () => {
    expect(destinationsFor(email({ headers: { "x-myimpact-forwarded": "true" } }))).toEqual([]);
    expect(destinationsFor(email({ from: "maddie@myimpact.uk" }))).toEqual([]);
    expect(destinationsFor(email({ from: "maddie@socialvalueengine.com" }))).toEqual([]);
  });

  it("deduplicates mapped recipients and returns retryable failure on send errors", async () => {
    expect(destinationsFor(email({ to: ["MADDIE@MYIMPACT.UK", "maddie@myimpact.uk"] }))).toHaveLength(1);
    state.send.mockResolvedValue({ data: null, error: { message: "Temporary failure" } });
    expect((await signed({ type: "email.received", data: { email_id: "inbound-1" } })).status).toBe(503);
  });
});