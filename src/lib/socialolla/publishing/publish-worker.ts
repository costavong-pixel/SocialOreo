import { randomUUID } from "node:crypto";
import type { PublishingPlatform } from "./platform-adaptation";
import { createPublishingProvider, PublishingProviderDisabledError } from "./provider";
import { claimDuePublishJob, markPublishFailure, markPublishProviderStarted, markPublishSuccess } from "./job-service";
import type { PostVariant } from "./contracts";
import { createLocalPrivateMediaStorage } from "@/lib/socialolla/media/local-storage";

export type PublishWorkerOutcome =
  | { status: "PUBLISHED"; jobId: string; replayed: boolean }
  | { status: "FAILED"; jobId: string; retryScheduled: boolean; error: string }
  | { status: "RECONCILIATION_REQUIRED"; jobId: string; error: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Publish attempt failed";
}

function toVariant(row: {
  id: string;
  postRequestId: string;
  platform: string;
  title: string;
  caption: string | null;
  hashtags: string[];
  cta: string | null;
  mediaAssetIds: string[];
}): PostVariant {
  return {
    id: row.id,
    postId: row.postRequestId,
    platform: row.platform,
    content: {
      text: [row.title, row.caption, row.cta, row.hashtags.join(" ")].filter(Boolean).join("\n\n"),
      mediaAssetIds: row.mediaAssetIds,
    },
  };
}

/**
 * One bounded worker pass. Claims are durable and destination-scoped; a
 * provider-disabled adapter records a terminal failure rather than a fake
 * receipt. A future provider implementation can be inserted behind the same
 * interface without changing job state semantics.
 */
export async function processDuePublishJobs(input: {
  now?: Date;
  workerId?: string;
  maxJobs?: number;
} = {}): Promise<PublishWorkerOutcome[]> {
  const now = input.now ?? new Date();
  const workerId = input.workerId ?? `publish-worker:${randomUUID()}`;
  const maxJobs = Math.max(1, Math.min(50, input.maxJobs ?? 10));
  const outcomes: PublishWorkerOutcome[] = [];

  for (let index = 0; index < maxJobs; index += 1) {
    const claimed = await claimDuePublishJob({ now, workerId });
    if (!claimed) break;
    const destination = claimed.job.postDestination;
    let providerEnabled = false;
    let providerCallStarted = false;
    try {
      const platform = destination.platform as PublishingPlatform;
      const provider = createPublishingProvider(platform, { mediaStorage: createLocalPrivateMediaStorage() });
      providerEnabled = provider.enabled;
      providerCallStarted = await markPublishProviderStarted({ jobId: claimed.job.id, claimToken: claimed.job.claimToken, startedAt: now });
      if (!providerCallStarted) continue;
      const receipt = await provider.publish({
        destinationExternalId: destination.destination.externalId,
        platform,
        variant: toVariant(destination.variant),
      });
      try {
        const result = await markPublishSuccess({
          jobId: claimed.job.id,
          claimToken: claimed.job.claimToken,
          postDestinationId: claimed.job.postDestinationId,
          attemptNumber: claimed.attempt.attemptNumber,
          receipt,
        });
        if (result.published) {
          outcomes.push({ status: "PUBLISHED", jobId: claimed.job.id, replayed: result.replayed });
        } else {
          outcomes.push({ status: "RECONCILIATION_REQUIRED", jobId: claimed.job.id, error: "Provider receipt was returned but the publish job was no longer owned by this worker." });
        }
      } catch (error) {
        // A provider receipt exists but local acknowledgement failed. Do not
        // enqueue another external publish; stale-lease recovery will move
        // this job to explicit reconciliation instead.
        outcomes.push({ status: "RECONCILIATION_REQUIRED", jobId: claimed.job.id, error: errorMessage(error) });
      }
    } catch (error) {
      const message = errorMessage(error);
      if (providerCallStarted && providerEnabled && !(error instanceof PublishingProviderDisabledError)) {
        outcomes.push({ status: "RECONCILIATION_REQUIRED", jobId: claimed.job.id, error: message });
        continue;
      }
      const result = await markPublishFailure({
        jobId: claimed.job.id,
        claimToken: claimed.job.claimToken,
        postDestinationId: claimed.job.postDestinationId,
        attemptNumber: claimed.attempt.attemptNumber,
        now,
        error,
        retryable: !(error instanceof PublishingProviderDisabledError),
      });
      if (result.accepted) outcomes.push({ status: "FAILED", jobId: claimed.job.id, retryScheduled: result.retryScheduled, error: message });
    }
  }
  return outcomes;
}
