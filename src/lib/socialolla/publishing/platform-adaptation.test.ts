import { describe, expect, it } from "vitest";
import { adaptPlatformDraft, platformCapabilities } from "./platform-adaptation";

describe("provider-neutral platform adaptation", () => {
  it("creates an editable Instagram caption with normalized hashtags", () => {
    const variant = adaptPlatformDraft("instagram", {
      title: "Launch",
      caption: "A useful launch note",
      hashtags: ["#coffee", " bakery "],
      cta: "Visit us",
      language: "en",
    });
    expect(variant).toMatchObject({
      platform: "instagram",
      caption: "A useful launch note\n\nVisit us\n\n#coffee #bakery",
      hashtags: ["#coffee", "#bakery"],
      characterLimit: 2200,
    });
  });

  it("keeps platform adaptation separate and rejects unreviewed platforms", () => {
    expect(adaptPlatformDraft("tiktok", { title: "Hook", caption: "Body", hashtags: [], language: "en" }).platform).toBe("tiktok");
    expect(platformCapabilities("instagram")?.video).toBe(true);
    expect(platformCapabilities("linkedin")).toBeNull();
    expect(() => adaptPlatformDraft("linkedin", { title: "x", caption: "y", hashtags: [], language: "en" })).toThrow("No reviewed platform adaptation");
  });

  it("bounds generated text by code-point count", () => {
    const variant = adaptPlatformDraft("instagram", { title: "x", caption: "a".repeat(2500), hashtags: [], language: "en" });
    expect(Array.from(variant.caption).length).toBe(2200);
  });
});
