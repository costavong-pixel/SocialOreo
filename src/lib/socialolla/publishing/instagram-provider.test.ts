import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findFirst: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { destination: { findFirst: mocks.findFirst }, mediaAsset: { findFirst: mocks.findFirst } } }));

describe("Instagram publishing provider gate", () => {
  it("fails closed before reading credentials while provider policy is disabled", async () => {
    vi.stubEnv("SOCIALOLLA_PROVIDER_DISABLED", "true");
    vi.stubEnv("SOCIALOLLA_INSTAGRAM_PUBLISH_ENABLED", "true");
    const { createInstagramPublishingProvider } = await import("./instagram-provider");
    const provider = createInstagramPublishingProvider({ put: vi.fn(), createControlledReadGrant: vi.fn() });
    await expect(provider.publish({ destinationExternalId: "dst-1", platform: "instagram", variant: { id: "v-1", postId: "p-1", platform: "instagram", content: { text: "x", mediaAssetIds: ["med-1"] } } })).rejects.toThrow("disabled");
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });
});
