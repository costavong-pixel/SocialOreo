import { describe, expect, it } from "vitest";
import { createPublishingProvider, PublishingProviderDisabledError } from "./provider";

describe("publishing provider boundary", () => {
  it("exposes reviewed capabilities without creating a fake receipt", async () => {
    const provider = createPublishingProvider("instagram");
    expect(provider.capabilities.images).toBe(true);
    expect(provider.enabled).toBe(false);
    await expect(provider.publish({
      destinationExternalId: "dst-1",
      platform: "instagram",
      variant: { id: "v-1", postId: "p-1", platform: "instagram", content: { text: "hello" } },
    })).rejects.toBeInstanceOf(PublishingProviderDisabledError);
  });

  it("rejects platforms without a reviewed launch contract", () => {
    expect(() => createPublishingProvider("linkedin")).toThrow("No publishing provider contract");
  });
});
