import type { FetchSocialAuditInput, NormalizedSocialAuditResult, SocialPlatform } from "./types";
import { providerDisabledEnabled, providerDisabledFixture } from "./provider-guard";
import { createApifyInstagramProvider } from "./apify-instagram-provider";
import { createApifyTikTokProvider } from "./apify-tiktok-provider";

export async function fetchSocialAudit(
  platform: SocialPlatform,
  input: FetchSocialAuditInput,
): Promise<NormalizedSocialAuditResult> {
  // The fixture remains the default. A second explicit flag is required before
  // constructing a paid/live adapter, so clearing provider-disabled mode alone
  // can never turn on external spend.
  if (providerDisabledEnabled()) {
    return providerDisabledFixture(platform, input);
  }
  if (process.env.SOCIALOLLA_LIVE_SOCIAL_PROVIDER_ENABLED !== "true") throw new Error("Live social providers are not enabled by policy.");
  const adapter = platform === "instagram" ? createApifyInstagramProvider() : platform === "tiktok" ? createApifyTikTokProvider() : null;
  if (!adapter) throw new Error(`No live social provider is configured for ${platform}.`);
  return adapter.fetchAudit(input);
}
