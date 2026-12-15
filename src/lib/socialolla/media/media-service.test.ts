import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), create: vi.fn(), findFirst: vi.fn() }));
vi.mock("@/lib/socialolla/workspace", () => ({ getOrCreatePersonalWorkspace: mocks.workspace }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { mediaAsset: { create: mocks.create, findFirst: mocks.findFirst } } }));

describe("owned private media service", () => {
  it("validates bytes, writes privately, and persists only owned metadata", async () => {
    mocks.workspace.mockResolvedValue({ id: "wsp-1", dbId: "ws-db-1" });
    mocks.create.mockResolvedValue({ externalId: "med-1", kind: "image", mimeType: "image/png", detectedMimeType: "image/png", sizeBytes: 4, originalName: "x.png", storageKey: "media/wsp-1/med-1" });
    const storage = { put: vi.fn(async ({ descriptor }: { descriptor: any }) => descriptor), createControlledReadGrant: vi.fn() };
    const { storeOwnedMedia } = await import("./media-service");
    const result = await storeOwnedMedia({ authUserId: "user-1", kind: "image", mimeType: "image/png", detectedMimeType: "image/png", sizeBytes: 4, originalName: "x.png", body: new Uint8Array([1, 2, 3, 4]), storage });
    expect(result).toMatchObject({ assetId: "med-1", ownerWorkspaceId: "wsp-1" });
    expect(storage.put).toHaveBeenCalledWith(expect.objectContaining({ descriptor: expect.objectContaining({ storageKey: expect.stringMatching(/^media\/wsp-1\//) }), body: expect.any(Uint8Array) }));
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ workspaceId: "ws-db-1", status: "READY" }) }));
  });

  it("does not create a grant for another workspace or an excessive lifetime", async () => {
    mocks.workspace.mockResolvedValue({ id: "wsp-1", dbId: "ws-db-1" });
    mocks.findFirst.mockResolvedValueOnce(null).mockResolvedValue({ externalId: "med-1", kind: "image", mimeType: "image/png", detectedMimeType: "image/png", sizeBytes: 4, originalName: "x.png", storageKey: "media/wsp-1/med-1" });
    const storage = { put: vi.fn(), createControlledReadGrant: vi.fn() };
    const { createOwnedMediaReadGrant } = await import("./media-service");
    await expect(createOwnedMediaReadGrant({ authUserId: "user-1", assetId: "med-foreign", expiresInSeconds: 30, storage })).rejects.toThrow("not found");
    await expect(createOwnedMediaReadGrant({ authUserId: "user-1", assetId: "med-1", expiresInSeconds: 301, storage })).rejects.toThrow("lifetime");
    expect(storage.createControlledReadGrant).not.toHaveBeenCalled();
  });
});
