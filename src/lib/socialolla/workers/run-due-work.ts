import { randomUUID } from "node:crypto";
import { processDuePublicProfileSnapshots } from "@/lib/snapshots/public-profile-snapshots";
import { processDuePublishJobs } from "@/lib/socialolla/publishing/publish-worker";

export type DueWorkResult = Readonly<{
  workerId: string;
  publish: Awaited<ReturnType<typeof processDuePublishJobs>>;
  watchProcessed: number;
}>;

/**
 * One-shot worker coordinator suitable for a future systemd timer/service.
 * It performs no provider enablement itself; provider policy remains enforced
 * inside each provider chokepoint.
 */
export async function runDueWork(input: { now?: Date; workerId?: string } = {}): Promise<DueWorkResult> {
  const now = input.now ?? new Date();
  const workerId = input.workerId ?? `socialolla-worker:${randomUUID()}`;
  const [publish, watchProcessed] = await Promise.all([
    processDuePublishJobs({ now, workerId: `${workerId}:publish` }),
    processDuePublicProfileSnapshots(now),
  ]);
  return { workerId, publish, watchProcessed };
}
