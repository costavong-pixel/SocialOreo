import { describe, expect, it } from "vitest";
import { normalizeWatchTarget, WatchTargetValidationError } from "./target-identity";

describe("Watch target identity", () => {
  it("normalizes reviewed Instagram and TikTok account URLs", () => {
    expect(normalizeWatchTarget("instagram", "https://www.instagram.com/creator_1/")).toEqual({
      platform: "instagram",
      accountId: "creator_1",
      canonicalUrl: "https://www.instagram.com/creator_1/",
    });
    expect(normalizeWatchTarget("tiktok", "https://m.tiktok.com/@Creator_1")).toEqual({
      platform: "tiktok",
      accountId: "Creator_1",
      canonicalUrl: "https://www.tiktok.com/@Creator_1",
    });
  });

  it.each([
    "http://www.instagram.com/creator/",
    "https://localhost/creator/",
    "https://127.0.0.1/creator/",
    "https://169.254.169.254/latest/meta-data/",
    "https://www.instagram.com/creator/?next=https://localhost/",
    "https://evil.example/creator/",
    "file:///C:/secret.txt",
  ])("rejects unsafe target %s", (url) => {
    expect(() => normalizeWatchTarget("instagram", url)).toThrow(WatchTargetValidationError);
  });

  it("rejects a video URL when an account identity is required", () => {
    expect(() => normalizeWatchTarget("tiktok", "https://www.tiktok.com/@creator/video/123")).toThrow("profile URL");
  });
});
