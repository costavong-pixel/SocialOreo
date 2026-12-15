import type { PlatformCapabilities, PostVariant, ProviderReceipt } from "./contracts";
import { platformCapabilities, type PublishingPlatform } from "./platform-adaptation";
import type { PrivateMediaStorage } from "@/lib/socialolla/media/media";

export type PublishProviderInput = Readonly<{
  destinationExternalId: string;
  platform: PublishingPlatform;
  variant: PostVariant;
}>;

export interface PublishProvider {
  readonly platform: PublishingPlatform;
  readonly capabilities: PlatformCapabilities;
  readonly enabled: boolean;
  publish(input: PublishProviderInput): Promise<ProviderReceipt>;
}

export class PublishingProviderDisabledError extends Error {
  constructor(platform: string) {
    super(`Live publishing is disabled for ${platform}; no provider request was made.`);
    this.name = "PublishingProviderDisabledError";
  }
}

/**
 * The registry is deliberately fail-closed. A disabled adapter is useful to
 * the scheduler for explicit failure/status evidence, but it can never return
 * a fabricated provider receipt.
 */
export function createPublishingProvider(platform: string, options: { mediaStorage?: PrivateMediaStorage } = {}): PublishProvider {
  const capabilities = platformCapabilities(platform);
  if (!capabilities || (platform !== "instagram" && platform !== "tiktok")) {
    throw new Error(`No publishing provider contract exists for ${platform}`);
  }
  if (platform === "instagram" && options.mediaStorage && process.env.SOCIALOLLA_INSTAGRAM_PUBLISH_ENABLED === "true" && process.env.SOCIALOLLA_PROVIDER_DISABLED !== "true") {
    // Type-only import keeps the provider boundary acyclic while allowing the
    // real adapter to remain isolated behind the explicit runtime gate.
    const { createInstagramPublishingProvider } = require("./instagram-provider") as typeof import("./instagram-provider");
    return createInstagramPublishingProvider(options.mediaStorage);
  }
  return {
    platform,
    capabilities,
    enabled: false,
    async publish() {
      throw new PublishingProviderDisabledError(platform);
    },
  };
}
