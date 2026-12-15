import { describe, expect, it } from "vitest";
import { detectMediaMimeType, mediaLimits, MediaValidationError, privateMediaStorageKey, validateMediaDescriptor } from "./media";

const valid = {
  assetId: "asset_123",
  ownerWorkspaceId: "ws_123",
  kind: "image" as const,
  mimeType: "image/png",
  detectedMimeType: "image/png",
  sizeBytes: 1024,
  originalName: "launch.png",
  storageKey: "media/ws_123/asset_123",
};

describe("private media boundary", () => {
  it("detects supported media from file signatures rather than trusting extensions", () => {
    expect(detectMediaMimeType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(detectMediaMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectMediaMimeType(new TextEncoder().encode("not media"))).toBeNull();
  });
  it("accepts an owned, MIME-verified private asset", () => {
    expect(validateMediaDescriptor(valid)).toMatchObject(valid);
  });

  it("builds a workspace-scoped private storage key", () => {
    expect(privateMediaStorageKey("ws_123", "asset_123")).toBe("media/ws_123/asset_123");
  });

  it.each([
    ["remote storage key", { storageKey: "https://example.test/file.png" }],
    ["path traversal", { storageKey: "media/ws_123/../other/file.png" }],
    ["foreign workspace", { storageKey: "media/ws_other/asset_123" }],
    ["MIME mismatch", { detectedMimeType: "image/jpeg" }],
  ])("rejects %s", (_label, override) => {
    expect(() => validateMediaDescriptor({ ...valid, ...override })).toThrow(MediaValidationError);
  });

  it("enforces separate image and video size limits", () => {
    expect(() => validateMediaDescriptor({ ...valid, sizeBytes: mediaLimits.imageBytes + 1 })).toThrow("size limit");
    expect(validateMediaDescriptor({
      ...valid,
      kind: "video",
      mimeType: "video/mp4",
      detectedMimeType: "video/mp4",
      originalName: "clip.mp4",
      sizeBytes: mediaLimits.videoBytes,
      storageKey: "media/ws_123/video_123",
    })).toMatchObject({ kind: "video" });
  });
});
