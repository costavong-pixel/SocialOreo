import { afterEach, describe, expect, it, vi } from "vitest";

const fetchAudit = vi.fn(async () => ({ profile: { platform: "instagram", provider: "apify", profileUrl: "https://www.instagram.com/test/" }, videos: [] }));

vi.mock("./apify-instagram-provider", () => ({ createApifyInstagramProvider: () => ({ fetchAudit }) }));
vi.mock("./apify-tiktok-provider", () => ({ createApifyTikTokProvider: () => ({ fetchAudit }) }));

describe("social provider router", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

  it("uses the deterministic fixture while provider-disabled mode is on", async () => {
    vi.stubEnv("SOCIALOLLA_PROVIDER_DISABLED", "true");
    const { fetchSocialAudit } = await import("./provider-router");
    const result = await fetchSocialAudit("instagram", { url: "https://www.instagram.com/test/", limit: 30 });
    expect(result.profile.provider).toBe("provider-disabled");
    expect(fetchAudit).not.toHaveBeenCalled();
  });

  it("requires a second explicit flag before constructing a live provider", async () => {
    vi.stubEnv("SOCIALOLLA_PROVIDER_DISABLED", "false");
    const { fetchSocialAudit } = await import("./provider-router");
    await expect(fetchSocialAudit("instagram", { url: "https://www.instagram.com/test/", limit: 30 })).rejects.toThrow("not enabled by policy");
  });

  it("dispatches the reviewed live adapter only when both gates are explicit", async () => {
    vi.stubEnv("SOCIALOLLA_PROVIDER_DISABLED", "false");
    vi.stubEnv("SOCIALOLLA_LIVE_SOCIAL_PROVIDER_ENABLED", "true");
    const { fetchSocialAudit } = await import("./provider-router");
    await expect(fetchSocialAudit("instagram", { url: "https://www.instagram.com/test/", limit: 30 })).resolves.toMatchObject({ profile: { provider: "apify" } });
    expect(fetchAudit).toHaveBeenCalledOnce();
  });
});
