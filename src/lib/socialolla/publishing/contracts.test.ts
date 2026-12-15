import { describe, expect, it } from "vitest";
import {
  canTransitionAttempt, canTransitionJob, derivePublishIdempotencyKey, sanitizeProviderReceipt,
  transitionJob, validatePublishMode, validateVariantCapabilities,
  type PlatformCapabilities, type PostVariant,
} from "./contracts";

const allCapabilities: PlatformCapabilities = {
  text: true, images: true, video: true, carousel: true, firstComment: true,
  repost: true, scheduling: true, publishNow: true, metrics: true,
};
const variant: PostVariant = {
  id: "var-1", postId: "post-1", platform: "example",
  content: { text: "hello", images: [{ assetId: "asset-1", kind: "image", mimeType: "image/jpeg", storageKey: "media/ws-1/asset-1" }], firstComment: "thanks" },
};

describe("SocialOlla publishing contracts", () => {
  it("validates content against platform capabilities deterministically", () => {
    const result = validateVariantCapabilities(variant, { ...allCapabilities, images: false, firstComment: false });
    expect(result).toEqual({ valid: false, errors: ["images are not supported", "first comment is not supported"] });
  });
  it("validates publish-now and scheduled modes", () => {
    expect(validatePublishMode("publish-now", { ...allCapabilities, publishNow: false })).toEqual({ valid: false, errors: ["publish-now is not supported"] });
    expect(validatePublishMode("scheduled", { ...allCapabilities, scheduling: false }, "2026-08-22T12:00:00.000Z")).toEqual({ valid: false, errors: ["scheduling is not supported"] });
    expect(validatePublishMode("scheduled", allCapabilities, "not-a-date").valid).toBe(false);
  });
  it("allows only explicit job and attempt state transitions", () => {
    expect(canTransitionJob("draft", "queued")).toBe(true);
    expect(canTransitionJob("succeeded", "running")).toBe(false);
    expect(canTransitionAttempt("failed", "pending")).toBe(true);
    expect(() => transitionJob("queued", "succeeded")).toThrow("queued -> succeeded");
  });
  it("derives a stable destination-scoped idempotency key", () => {
    const input = { workspaceId: "wsp-1", postId: "post-1", destinationId: "dst-1", variantId: "var-1" };
    expect(derivePublishIdempotencyKey(input)).toBe(derivePublishIdempotencyKey({ ...input }));
    expect(derivePublishIdempotencyKey(input)).not.toBe(derivePublishIdempotencyKey({ ...input, destinationId: "dst-2" }));
    expect(derivePublishIdempotencyKey(input)).toMatch(/^so:wsp-1:publish:[a-f0-9]{64}$/);
  });
  it("removes sensitive receipt metadata recursively while retaining safe fields", () => {
    const safe = sanitizeProviderReceipt({
      provider: "example", externalId: "external-1",
      metadata: { campaign: "launch", accessToken: "secret", nested: { apiKey: "secret", count: 2 }, values: ["ok", "Bearer secret"] },
    });
    expect(safe.metadata).toEqual({ campaign: "launch", nested: { count: 2 }, values: ["ok"] });
    expect(JSON.stringify(safe)).not.toMatch(/secret|token|bearer/i);
  });
});
