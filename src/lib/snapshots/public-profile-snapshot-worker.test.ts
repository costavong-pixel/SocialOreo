import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMonitorFindMany = vi.fn();
const mockMonitorFindFirst = vi.fn();
const mockMonitorFindUniqueOrThrow = vi.fn();
const mockMonitorUpdateMany = vi.fn();
const mockSnapshotFindUnique = vi.fn();
const mockSnapshotFindFirst = vi.fn();
const mockSnapshotUpsert = vi.fn();
const mockFetchSocialAudit = vi.fn();
const mockWorkspace = vi.fn();
const mockEntitlementFindFirst = vi.fn();
const mockHoldCredits = vi.fn();
const mockFinalizeCredits = vi.fn();
const mockRefundCredits = vi.fn();

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    publicProfileMonitor: {
      findMany: (...args: unknown[]) => mockMonitorFindMany(...args),
      findFirst: (...args: unknown[]) => mockMonitorFindFirst(...args),
      findUniqueOrThrow: (...args: unknown[]) => mockMonitorFindUniqueOrThrow(...args),
      updateMany: (...args: unknown[]) => mockMonitorUpdateMany(...args),
    },
    publicProfileSnapshot: {
      findUnique: (...args: unknown[]) => mockSnapshotFindUnique(...args),
      findFirst: (...args: unknown[]) => mockSnapshotFindFirst(...args),
      upsert: (...args: unknown[]) => mockSnapshotUpsert(...args),
    },
    entitlementSnapshot: {
      findFirst: (...args: unknown[]) => mockEntitlementFindFirst(...args),
    },
  },
}));

vi.mock("@/lib/providers/social/provider-router", () => ({
  fetchSocialAudit: (...args: unknown[]) => mockFetchSocialAudit(...args),
}));

vi.mock("@/lib/socialolla/workspace", () => ({
  getOrCreatePersonalWorkspace: (...args: unknown[]) => mockWorkspace(...args),
}));

vi.mock("@/lib/socialolla/credits/batch-service", () => ({
  holdCredits: (...args: unknown[]) => mockHoldCredits(...args),
  finalizeCredits: (...args: unknown[]) => mockFinalizeCredits(...args),
  refundCredits: (...args: unknown[]) => mockRefundCredits(...args),
}));

describe("scheduled public snapshots", () => {
  const now = new Date("2026-07-16T12:00:00.000Z");
  const monitor = {
    id: "monitor-1",
    userId: "user-1",
    platform: "instagram",
    provider: "apify",
    profileUrl: "https://www.instagram.com/example/",
    reelLimit: 30,
    cadenceHours: 168,
    enabled: true,
    captureState: "IDLE",
    claimToken: null,
    claimedAt: null,
    lastCapturedAt: null,
    lastCaptureKey: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockMonitorFindMany.mockResolvedValue([]);
    mockMonitorFindFirst.mockResolvedValueOnce({ ...monitor }).mockResolvedValue(null);
    mockMonitorFindUniqueOrThrow.mockImplementation(async () => ({
      ...monitor,
      captureState: "PROCESSING",
      claimToken: mockMonitorUpdateMany.mock.calls.find((call) => call[0]?.data?.captureState === "PROCESSING")?.[0]?.data?.claimToken,
    }));
    mockMonitorUpdateMany.mockResolvedValue({ count: 1 });
    mockSnapshotFindUnique.mockResolvedValue(null);
    mockSnapshotFindFirst.mockResolvedValue(null);
    mockSnapshotUpsert.mockResolvedValue({ snapshot: true });
    mockWorkspace.mockResolvedValue({ dbId: "workspace-1", id: "workspace-external-1" });
    mockEntitlementFindFirst.mockResolvedValue({ watchCreditsPerRequest: 1 });
    mockHoldCredits.mockResolvedValue({ held: true, replayed: false });
    mockFinalizeCredits.mockResolvedValue({ finalized: true, replayed: false });
    mockRefundCredits.mockResolvedValue({ refunded: true, replayed: false });
    mockFetchSocialAudit.mockResolvedValue({
      profile: { platform: "instagram", provider: "apify", profileUrl: monitor.profileUrl, followerCount: 100 },
      videos: [{ platform: "instagram", provider: "apify", url: "https://www.instagram.com/reel/a/", hashtags: [], mentions: [], viewCount: 200, likeCount: 20 }],
    });
  });

  it("claims, charges, persists an observed sample, and schedules the next weekly refresh", async () => {
    const { processDuePublicProfileSnapshots } = await import("./public-profile-snapshots");

    await expect(processDuePublicProfileSnapshots(now)).resolves.toBe(1);

    expect(mockFetchSocialAudit).toHaveBeenCalledWith("instagram", { url: monitor.profileUrl, limit: 30 });
    expect(mockHoldCredits).toHaveBeenCalledOnce();
    expect(mockFinalizeCredits).toHaveBeenCalledOnce();
    expect(mockRefundCredits).not.toHaveBeenCalled();
    expect(mockSnapshotUpsert).toHaveBeenCalledWith({
      where: { captureKey: expect.stringContaining("monitor-1") },
      create: expect.objectContaining({ monitorId: "monitor-1", capturedAt: now, totalViews: 200, visibleInteractionRate: 0.1, sourceUrls: ["https://www.instagram.com/reel/a/"] }),
      update: expect.objectContaining({ capturedAt: now, totalViews: 200, sourceUrls: ["https://www.instagram.com/reel/a/"] }),
    });
    expect(mockMonitorUpdateMany).toHaveBeenCalled();
  });

  it("refunds a failed provider refresh and schedules a bounded retry", async () => {
    mockFetchSocialAudit.mockRejectedValue(new Error("Provider unavailable"));
    const { processDuePublicProfileSnapshots } = await import("./public-profile-snapshots");

    await expect(processDuePublicProfileSnapshots(now)).resolves.toBe(1);

    expect(mockSnapshotUpsert).not.toHaveBeenCalled();
    expect(mockFinalizeCredits).not.toHaveBeenCalled();
    expect(mockRefundCredits).toHaveBeenCalledOnce();
    expect(mockMonitorUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastError: "Provider refresh failed.", nextCaptureAt: new Date("2026-07-17T12:00:00.000Z") }),
    }));
  });

  it("does not call the provider for a duplicate capture key", async () => {
    mockSnapshotFindUnique.mockResolvedValue({ id: "existing-snapshot" });
    const { processDuePublicProfileSnapshots } = await import("./public-profile-snapshots");

    await expect(processDuePublicProfileSnapshots(now)).resolves.toBe(0);

    expect(mockFetchSocialAudit).not.toHaveBeenCalled();
    expect(mockHoldCredits).not.toHaveBeenCalled();
    expect(mockSnapshotUpsert).not.toHaveBeenCalled();
  });

  it("does not persist after the monitor is paused during provider work", async () => {
    mockMonitorFindUniqueOrThrow.mockImplementation(async () => ({
      ...monitor,
      enabled: false,
      captureState: "PROCESSING",
      claimToken: mockMonitorUpdateMany.mock.calls.find((call) => call[0]?.data?.captureState === "PROCESSING")?.[0]?.data?.claimToken,
    }));
    const { processDuePublicProfileSnapshots } = await import("./public-profile-snapshots");

    await expect(processDuePublicProfileSnapshots(now)).resolves.toBe(1);

    expect(mockFetchSocialAudit).toHaveBeenCalledOnce();
    expect(mockSnapshotUpsert).not.toHaveBeenCalled();
    expect(mockRefundCredits).toHaveBeenCalledOnce();
  });
});
