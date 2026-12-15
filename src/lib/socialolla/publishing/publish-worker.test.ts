import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  claimDuePublishJob: vi.fn(),
  markPublishProviderStarted: vi.fn(),
  markPublishSuccess: vi.fn(),
  markPublishFailure: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("./job-service", () => ({
  claimDuePublishJob: mocks.claimDuePublishJob,
  markPublishProviderStarted: mocks.markPublishProviderStarted,
  markPublishSuccess: mocks.markPublishSuccess,
  markPublishFailure: mocks.markPublishFailure,
}));
vi.mock("./provider", async () => {
  const actual = await vi.importActual<typeof import("./provider")>("./provider");
  return {
    ...actual,
    createPublishingProvider: vi.fn(() => ({
      platform: "instagram",
      capabilities: {} as never,
      enabled: true,
      publish: mocks.publish,
    })),
  };
});

function claimedJob() {
  return {
    job: {
      id: "job-1",
      postDestinationId: "pd-1",
      claimToken: "worker:token",
      postDestination: {
        platform: "instagram",
        destination: { externalId: "dst-1" },
        variant: { id: "v-1", postRequestId: "post-1", platform: "instagram", title: "Title", caption: "Caption", hashtags: ["#tag"], cta: "Go", mediaAssetIds: [] },
      },
    },
    attempt: { attemptNumber: 1 },
  };
}

describe("durable Post publish worker", () => {
  it("passes a canonical variant to the provider and records the receipt", async () => {
    mocks.claimDuePublishJob.mockResolvedValueOnce(claimedJob()).mockResolvedValueOnce(null);
    mocks.markPublishProviderStarted.mockResolvedValue(true);
    mocks.publish.mockResolvedValue({ provider: "instagram", externalId: "ig-1", publishedAt: "2026-08-22T00:00:00.000Z" });
    mocks.markPublishSuccess.mockResolvedValue({ published: true, replayed: false });
    const { processDuePublishJobs } = await import("./publish-worker");
    const result = await processDuePublishJobs({ now: new Date("2026-08-22T00:00:00.000Z"), workerId: "test-worker" });
    expect(result).toEqual([{ status: "PUBLISHED", jobId: "job-1", replayed: false }]);
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({ destinationExternalId: "dst-1", platform: "instagram", variant: expect.objectContaining({ content: { text: "Title\n\nCaption\n\nGo\n\n#tag", mediaAssetIds: [] } }) }));
    expect(mocks.markPublishSuccess).toHaveBeenCalled();
  });

  it("marks disabled provider work as a non-retryable failure", async () => {
    mocks.claimDuePublishJob.mockResolvedValueOnce(claimedJob()).mockResolvedValueOnce(null);
    mocks.markPublishProviderStarted.mockResolvedValue(true);
    const { createPublishingProvider, PublishingProviderDisabledError } = await import("./provider");
    (createPublishingProvider as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(() => ({
      platform: "instagram",
      capabilities: {} as never,
      enabled: false,
      publish: vi.fn().mockRejectedValue(new PublishingProviderDisabledError("instagram")),
    }));
    mocks.markPublishFailure.mockResolvedValue({ accepted: true, replayed: false, retryScheduled: false });
    const { processDuePublishJobs } = await import("./publish-worker");
    const result = await processDuePublishJobs({ maxJobs: 1 });
    expect(result[0]).toMatchObject({ status: "FAILED", retryScheduled: false });
    expect(mocks.markPublishFailure).toHaveBeenCalledWith(expect.objectContaining({ retryable: false }));
  });
});
