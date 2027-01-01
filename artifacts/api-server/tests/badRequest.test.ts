/**
 * Malformed requests: that a missing or wrong field, or a body that is not
 * JSON, is answered with 400 and a one-line log instead of reaching the
 * handlers that report a server error, and that the value preview accepts a
 * request without a description.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import request from "supertest";
import { CalculateImpactBody } from "@workspace/api-zod";
import { badRequestBody, badRequestHandler, withDefaults } from "../src/lib/badRequest.js";

const VALID = {
  description: "Litter pick",
  activities: [{ activityId: "litter_pick", quantity: 2, hoursPerYear: 4 }],
  donationsGBP: 0,
  additionalVolunteerHours: 0,
};

/** Set by the stand-in for Sentry's handler and the 500 fallback in app.ts. */
let reachedServerErrorHandlers = false;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.post("/api/impact/calculate", (req, res) => {
    res.json({ ok: true, body: CalculateImpactBody.parse(req.body) });
  });
  app.post("/api/broken", () => {
    throw new Error("the database is down");
  });
  app.use(badRequestHandler);
  app.use((_err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    reachedServerErrorHandlers = true;
    res.status(500).json({ error: "Internal server error" });
  });
  return app;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  reachedServerErrorHandlers = false;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("badRequestHandler", () => {
  it("answers 400 and names the field when one is missing, as on 1 January 2027", async () => {
    const { description: _left, ...withoutDescription } = VALID;
    const res = await request(makeApp()).post("/api/impact/calculate").send(withoutDescription);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: "Some of the details sent were missing or not in the expected form.",
      fields: ["description"],
    });
    expect(reachedServerErrorHandlers).toBe(false);
    expect(warn).toHaveBeenCalledWith("[bad-request] POST /api/impact/calculate: description");
  });

  it("names nested fields by their path, each once, and never repeats what was sent", async () => {
    const res = await request(makeApp())
      .post("/api/impact/calculate")
      .send({ ...VALID, donationsGBP: "a secret", activities: [{ activityId: "litter_pick", quantity: "two" }] });
    expect(res.status).toBe(400);
    expect(res.body.fields.sort()).toEqual(["activities.0.hoursPerYear", "activities.0.quantity", "donationsGBP"]);
    expect(JSON.stringify(res.body)).not.toContain("a secret");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("a secret");
  });

  it("answers 400 when the body is not JSON", async () => {
    const res = await request(makeApp())
      .post("/api/impact/calculate")
      .set("Content-Type", "application/json")
      .send('{"description": ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "The request body is not valid JSON." });
    expect(reachedServerErrorHandlers).toBe(false);
  });

  it("leaves real server errors to the handlers after it", async () => {
    const res = await request(makeApp()).post("/api/broken").send({});
    expect(res.status).toBe(500);
    expect(reachedServerErrorHandlers).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("lets a well-formed request through untouched", async () => {
    const res = await request(makeApp()).post("/api/impact/calculate").send(VALID);
    expect(res.status).toBe(200);
    expect(res.body.body).toEqual(VALID);
  });
});

describe("badRequestBody", () => {
  it("is null for anything that is not the sender's mistake", () => {
    expect(badRequestBody(new Error("boom"))).toBeNull();
    expect(badRequestBody(null)).toBeNull();
    expect(badRequestBody("nonsense")).toBeNull();
    expect(badRequestBody({ name: "ZodError" })).toBeNull();
  });

  it("names the whole request when the body itself is the wrong kind", () => {
    let thrown: unknown;
    try {
      CalculateImpactBody.parse("not an object");
    } catch (err) {
      thrown = err;
    }
    expect(badRequestBody(thrown)?.fields).toEqual(["(request)"]);
  });
});

describe("withDefaults, as the value preview uses it", () => {
  const { description: _left, ...withoutDescription } = VALID;

  it("lets a request without a description be valued", () => {
    expect(CalculateImpactBody.parse(withDefaults(withoutDescription, { description: "" }))).toEqual({
      ...VALID,
      description: "",
    });
    expect(CalculateImpactBody.parse(withDefaults({ ...VALID, description: null }, { description: "" })).description).toBe("");
  });

  it("keeps a description that was sent, and every other field", () => {
    expect(withDefaults(VALID, { description: "" })).toEqual(VALID);
    expect(withDefaults({ ...VALID, kind: "quick_log" }, { description: "" })).toHaveProperty("kind", "quick_log");
  });

  it("still refuses a request that is wrong in another way", () => {
    expect(() => CalculateImpactBody.parse(withDefaults({ description: 5, ...withoutDescription }, { description: "" }))).toThrow();
    expect(() => CalculateImpactBody.parse(withDefaults({ activities: [] }, { description: "" }))).toThrow();
    expect(() => CalculateImpactBody.parse(withDefaults(null, { description: "" }))).toThrow();
    expect(() => CalculateImpactBody.parse(withDefaults([VALID], { description: "" }))).toThrow();
  });
});
