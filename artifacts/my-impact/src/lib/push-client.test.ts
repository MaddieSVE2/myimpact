import { describe, expect, it } from "vitest";
import { subscriptionKeyDiffers } from "./push-client";

const key = (...bytes: number[]) => new Uint8Array(bytes);

describe("subscriptionKeyDiffers", () => {
  it("is false when the browser subscribed with the server's current key", () => {
    expect(subscriptionKeyDiffers(key(4, 1, 2, 3).buffer, key(4, 1, 2, 3))).toBe(false);
  });

  it("is true when the server key has been replaced", () => {
    expect(subscriptionKeyDiffers(key(4, 1, 2, 3).buffer, key(4, 1, 2, 9))).toBe(true);
  });

  it("is true when the keys have different lengths", () => {
    expect(subscriptionKeyDiffers(key(4, 1, 2).buffer, key(4, 1, 2, 3))).toBe(true);
  });

  it("leaves a subscription alone when the browser does not report its key", () => {
    expect(subscriptionKeyDiffers(null, key(4, 1, 2, 3))).toBe(false);
    expect(subscriptionKeyDiffers(undefined, key(4, 1, 2, 3))).toBe(false);
  });
});
