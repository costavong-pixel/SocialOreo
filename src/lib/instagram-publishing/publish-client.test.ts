import { afterEach, describe, expect, it, vi } from "vitest";
import { publishInstagramImage } from "./publish-client";

describe("Instagram publishing HTTP client", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("creates a media container and publishes it with bearer auth", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "container-1" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "media-1" }) });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("APP_URL", "https://socialolla.example.test");
    const result = await publishInstagramImage({ graphVersion: "v25.0", userId: "ig-1", accessToken: "secret", controlledMediaUrl: "https://socialolla.example.test/api/media/med-1?expires=1&signature=sig", caption: "hello" });
    expect(result).toEqual({ provider: "instagram", externalId: "media-1", metadata: { containerId: "container-1" } });
    expect(fetchMock).toHaveBeenNthCalledWith(1, "https://graph.instagram.com/v25.0/ig-1/media", expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer secret" }) }));
    expect(String(fetchMock.mock.calls[0][0])).not.toContain("secret");
    expect(new URLSearchParams(fetchMock.mock.calls[0][1].body).get("image_url")).toBe("https://socialolla.example.test/api/media/med-1?expires=1&signature=sig");
  });

  it.each(["http://localhost/file", "https://127.0.0.1/file", "file:///tmp/file", "https://attacker.example/api/media/med-1", "https://socialolla.example.test/other/med-1"]) ("rejects unsafe controlled media URL %s", async (controlledMediaUrl) => {
    vi.stubEnv("APP_URL", "https://socialolla.example.test");
    await expect(publishInstagramImage({ graphVersion: "v25.0", userId: "ig-1", accessToken: "secret", controlledMediaUrl })).rejects.toThrow(/controlled HTTPS|host is not allowed|approved application media endpoint/);
  });
});
