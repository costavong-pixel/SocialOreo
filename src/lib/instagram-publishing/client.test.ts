import { describe, expect, it, vi } from "vitest";
import { assertProfessionalAccount, getInstagramPublishingProfile, refreshInstagramPublishingToken } from "./client";

describe("Instagram publishing client boundary", () => {
  it("requires professional account identity", () => {
    expect(() => assertProfessionalAccount("PERSONAL")).toThrow("professional");
    expect(() => assertProfessionalAccount("BUSINESS")).not.toThrow();
  });

  it("uses bearer authorization rather than putting a token in the URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "ig-1", username: "owner", account_type: "BUSINESS" }) });
    vi.stubGlobal("fetch", fetchMock);
    await getInstagramPublishingProfile({ clientId: "c", clientSecret: "s", redirectUri: "https://staging.socialolla.com/callback", graphVersion: "v25.0", tokenEncryptionKey: "k" }, "secret-token");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).not.toContain("secret-token");
    expect(init.headers.Authorization).toBe("Bearer secret-token");
  });

  it("refreshes a still-valid long-lived token through Meta's refresh endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ access_token: "replacement", expires_in: 5184000 }) });
    vi.stubGlobal("fetch", fetchMock);
    await expect(refreshInstagramPublishingToken("old-token")).resolves.toEqual({ access_token: "replacement", expires_in: 5184000 });
    const requestUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(requestUrl.hostname).toBe("graph.instagram.com");
    expect(requestUrl.pathname).toBe("/refresh_access_token");
    expect(requestUrl.searchParams.get("grant_type")).toBe("ig_refresh_token");
  });
});
