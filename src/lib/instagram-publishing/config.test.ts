import { afterEach, describe, expect, it, vi } from "vitest";
import { getInstagramPublishingConfig, INSTAGRAM_PUBLISHING_SCOPES } from "./config";

describe("Instagram publishing configuration", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("requires dedicated publishing configuration and exposes only publish scopes", () => {
    vi.stubEnv("META_INSTAGRAM_CLIENT_ID", "client");
    vi.stubEnv("META_INSTAGRAM_CLIENT_SECRET", "secret");
    vi.stubEnv("APP_URL", "https://staging.socialolla.com/");
    vi.stubEnv("META_INSTAGRAM_TOKEN_ENCRYPTION_KEY", "key");
    expect(getInstagramPublishingConfig()).toMatchObject({ redirectUri: "https://staging.socialolla.com/api/meta/instagram/publish/callback" });
    expect(INSTAGRAM_PUBLISHING_SCOPES).toEqual(["instagram_business_basic", "instagram_business_content_publish"]);
  });
});
