import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ publish: vi.fn(), watch: vi.fn() }));
vi.mock("@/lib/socialolla/publishing/publish-worker", () => ({ processDuePublishJobs: mocks.publish }));
vi.mock("@/lib/snapshots/public-profile-snapshots", () => ({ processDuePublicProfileSnapshots: mocks.watch }));

describe("SocialOlla one-shot worker coordinator", () => {
  it("runs Post and Watch passes with bounded worker identities", async () => {
    mocks.publish.mockResolvedValue([{ status: "FAILED", jobId: "job-1", retryScheduled: false, error: "disabled" }]);
    mocks.watch.mockResolvedValue(2);
    const { runDueWork } = await import("./run-due-work");
    const now = new Date("2026-08-22T00:00:00.000Z");
    await expect(runDueWork({ now, workerId: "worker-1" })).resolves.toEqual({
      workerId: "worker-1",
      publish: [{ status: "FAILED", jobId: "job-1", retryScheduled: false, error: "disabled" }],
      watchProcessed: 2,
    });
    expect(mocks.publish).toHaveBeenCalledWith({ now, workerId: "worker-1:publish" });
    expect(mocks.watch).toHaveBeenCalledWith(now);
  });
});
