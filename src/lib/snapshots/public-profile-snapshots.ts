import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/db/prisma";
import { finalizeCredits, holdKey, holdCredits, refundCredits } from "@/lib/socialolla/credits/batch-service";
import { getOrCreatePersonalWorkspace } from "@/lib/socialolla/workspace";
import { fetchSocialAudit } from "@/lib/providers/social/provider-router";
import type { NormalizedSocialAuditResult, SocialPlatform, SocialProvider } from "@/lib/providers/social/types";
import { buildPublicMetrics } from "@/lib/reports/public-metrics";
import { executeDueWatchCapture, type WatchCaptureResult } from "@/lib/socialolla/watch/automatic-capture";
import { normalizeWatchTarget, type WatchPlatform } from "@/lib/socialolla/watch/target-identity";
import { buildSnapshotDelta } from "@/lib/socialolla/watch/snapshot-delta";
import { normalizeWatchCadence, sanitizedWatchError, watchCaptureKey, watchProviderCostEstimate } from "./watch-policy";

type SnapshotMetrics = {
  followerCount?: number;
  followingCount?: number;
  postCount?: number;
  reelsCollected: number;
  totalViews?: number;
  medianViews?: number;
  visibleInteractions?: number;
  visibleInteractionRate?: number;
};

type AuditSnapshotInput = {
  userId: string;
  auditJobId: string;
  profileUrl: string;
  platform: string;
  provider: string;
  reelLimit: number;
  capturedAt: Date;
  auditData: NormalizedSocialAuditResult;
};

function finiteInteger(value: number | undefined | null) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

function snapshotMetrics(auditData: NormalizedSocialAuditResult): SnapshotMetrics {
  const videos = auditData.videos.map((video, index) => ({
    id: video.providerVideoId ?? `${video.url}-${index}`,
    url: video.url,
    caption: video.caption,
    hashtags: video.hashtags,
    durationSeconds: video.durationSeconds,
    viewCount: video.viewCount,
    likeCount: video.likeCount,
    commentCount: video.commentCount,
    shareCount: video.shareCount,
    saveCount: video.saveCount,
    postedAt: video.postedAt ? new Date(video.postedAt) : undefined,
    thumbnailUrl: video.thumbnailUrl,
    audioName: video.audioName,
    transcriptIfAvailable: video.transcriptIfAvailable,
  }));
  const metrics = buildPublicMetrics(auditData.profile, videos);
  const visibleInteractionValues = videos.flatMap((video) => [video.likeCount, video.commentCount, video.shareCount, video.saveCount]
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0));
  const visibleInteractions = visibleInteractionValues.reduce((sum, value) => sum + value, 0);

  return {
    followerCount: finiteInteger(auditData.profile.followerCount),
    followingCount: finiteInteger(auditData.profile.followingCount),
    postCount: finiteInteger(auditData.profile.postCount),
    reelsCollected: videos.length,
    totalViews: finiteInteger(metrics.summary.totalViews),
    medianViews: finiteInteger(metrics.summary.medianViews),
    visibleInteractions: visibleInteractionValues.length ? visibleInteractions : undefined,
    visibleInteractionRate: metrics.summary.engagementPerView,
  };
}

function nextCaptureAt(from: Date, cadenceHours: number) {
  return new Date(from.getTime() + Math.max(1, cadenceHours) * 60 * 60 * 1000);
}

function asPlatform(value: string): SocialPlatform {
  if (value === "instagram" || value === "tiktok" || value === "youtube") return value;
  throw new Error(`Unsupported stored social platform: ${value}`);
}

function asProvider(value: string): SocialProvider {
  if (value === "apify" || value === "data365" || value === "youtube") return value;
  throw new Error(`Unsupported stored social provider: ${value}`);
}

export async function recordAuditPublicSnapshot(input: AuditSnapshotInput) {
  const monitor = await prisma.publicProfileMonitor.upsert({
    where: { userId_profileUrl: { userId: input.userId, profileUrl: input.profileUrl } },
    create: {
      userId: input.userId,
      profileUrl: input.profileUrl,
      platform: input.platform,
      provider: input.provider,
      reelLimit: input.reelLimit,
      providerCostEstimate: new Prisma.Decimal(watchProviderCostEstimate(input.platform, input.reelLimit)),
    },
    update: {
      platform: input.platform,
      provider: input.provider,
      reelLimit: input.reelLimit,
      providerCostEstimate: new Prisma.Decimal(watchProviderCostEstimate(input.platform, input.reelLimit)),
    },
  });
  const metrics = snapshotMetrics(input.auditData);
  const sourceUrls = input.auditData.videos.map((video) => video.url).filter(Boolean);
  await prisma.publicProfileSnapshot.upsert({
    where: { sourceAuditJobId: input.auditJobId },
    create: {
      monitorId: monitor.id,
      sourceAuditJobId: input.auditJobId,
      captureKey: `audit:${input.auditJobId}`,
      capturedAt: input.capturedAt,
      provider: input.auditData.profile.provider,
      providerCostEstimate: new Prisma.Decimal(watchProviderCostEstimate(input.platform, input.reelLimit)),
      sourceUrls,
      ...metrics,
    },
    update: {
      captureKey: `audit:${input.auditJobId}`,
      capturedAt: input.capturedAt,
      provider: input.auditData.profile.provider,
      providerCostEstimate: new Prisma.Decimal(watchProviderCostEstimate(input.platform, input.reelLimit)),
      sourceUrls,
      ...metrics,
    },
  });
  return prisma.publicProfileMonitor.update({
    where: { id: monitor.id },
    data: {
      lastCapturedAt: input.capturedAt,
      nextCaptureAt: monitor.enabled ? nextCaptureAt(input.capturedAt, monitor.cadenceHours) : null,
      lastError: null,
    },
  });
}

export async function backfillPublicSnapshotsForProfile(input: { userId: string; auditJobId: string }) {
  const audit = await prisma.auditJob.findFirst({
    where: { id: input.auditJobId, userId: input.userId, status: "COMPLETED" },
    include: { socialProfiles: true, socialVideos: true },
  });
  if (!audit) return null;

  const matchingAudits = await prisma.auditJob.findMany({
    where: { userId: input.userId, status: "COMPLETED", profileUrl: audit.profileUrl },
    orderBy: { completedAt: "asc" },
    include: { socialProfiles: true, socialVideos: true },
  });

  let monitor = null;
  for (const source of matchingAudits) {
    const profile = source.socialProfiles[0];
    if (!profile) continue;
    monitor = await recordAuditPublicSnapshot({
      userId: input.userId,
      auditJobId: source.id,
      profileUrl: source.profileUrl,
      platform: source.platform,
      provider: source.provider,
      reelLimit: source.reelLimit,
      capturedAt: source.completedAt ?? source.createdAt,
      auditData: {
        profile: {
          platform: asPlatform(profile.platform),
          provider: asProvider(profile.provider),
          username: profile.username ?? undefined,
          displayName: profile.displayName ?? undefined,
          profileUrl: profile.profileUrl,
          bio: profile.bio ?? undefined,
          followerCount: profile.followerCount ?? undefined,
          followingCount: profile.followingCount ?? undefined,
          postCount: profile.postCount ?? undefined,
          profileImageUrl: profile.profileImageUrl ?? undefined,
          rawProviderPayload: profile.rawProviderPayload,
        },
        videos: source.socialVideos.map((video) => ({
          platform: asPlatform(video.platform),
          provider: asProvider(video.provider),
          providerVideoId: video.providerVideoId ?? undefined,
          url: video.url,
          caption: video.caption ?? undefined,
          hashtags: video.hashtags,
          mentions: video.mentions,
          audioName: video.audioName ?? undefined,
          durationSeconds: video.durationSeconds ?? undefined,
          viewCount: video.viewCount ?? undefined,
          likeCount: video.likeCount ?? undefined,
          commentCount: video.commentCount ?? undefined,
          shareCount: video.shareCount ?? undefined,
          saveCount: video.saveCount ?? undefined,
          postedAt: video.postedAt?.toISOString(),
          thumbnailUrl: video.thumbnailUrl ?? undefined,
          videoUrlIfAvailable: video.videoUrlIfAvailable ?? undefined,
          transcriptIfAvailable: video.transcriptIfAvailable ?? undefined,
          rawProviderPayload: video.rawProviderPayload,
        })),
      },
    });
  }
  return monitor;
}

export async function enablePublicSnapshotMonitor(input: { userId: string; auditJobId: string }) {
  const monitor = await backfillPublicSnapshotsForProfile(input);
  if (!monitor) return null;
  return prisma.publicProfileMonitor.update({
    where: { id: monitor.id },
    data: { enabled: true, lastError: null, nextCaptureAt: new Date() },
  });
}

export async function pausePublicSnapshotMonitor(input: { userId: string; monitorId: string }) {
  await prisma.publicProfileMonitor.updateMany({
    where: { id: input.monitorId, userId: input.userId },
    data: { enabled: false, nextCaptureAt: null },
  });
}

function numericMetric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function captureMetrics(result: WatchCaptureResult): SnapshotMetrics {
  return {
    followerCount: finiteInteger(numericMetric(result.metrics.followerCount)),
    followingCount: finiteInteger(numericMetric(result.metrics.followingCount)),
    postCount: finiteInteger(numericMetric(result.metrics.postCount)),
    reelsCollected: finiteInteger(numericMetric(result.metrics.reelsCollected)) ?? 0,
    totalViews: finiteInteger(numericMetric(result.metrics.totalViews)),
    medianViews: finiteInteger(numericMetric(result.metrics.medianViews)),
    visibleInteractions: finiteInteger(numericMetric(result.metrics.visibleInteractions)),
    visibleInteractionRate: numericMetric(result.metrics.visibleInteractionRate),
  };
}

async function reconcilePendingWatchSettlements(now: Date): Promise<void> {
  const pending = await prisma.publicProfileMonitor.findMany({
    where: { captureState: { in: ["SETTLEMENT_PENDING", "REFUND_PENDING"] }, lastCaptureKey: { not: null } },
    orderBy: { updatedAt: "asc" },
    take: 10,
  });
  for (const monitor of pending) {
    const captureKey = monitor.lastCaptureKey;
    if (!captureKey) continue;
    try {
      const workspace = await getOrCreatePersonalWorkspace(monitor.userId);
      const entitlement = await prisma.entitlementSnapshot.findFirst({
        where: { workspaceId: workspace.dbId },
        orderBy: { validFrom: "desc" },
      });
      const cost = monitor.activeCaptureCost ?? entitlement?.watchCreditsPerRequest ?? 1;
      const intent = `so:watch-capture:${monitor.id}:${captureKey}`;
      const snapshot = await prisma.publicProfileSnapshot.findUnique({ where: { captureKey }, select: { id: true } });
      if (snapshot) {
        await finalizeCredits({ amount: cost, reference: `watch-capture:${monitor.id}:${captureKey}`, intent, actorAuthUserId: monitor.userId });
      } else {
        const hold = await prisma.creditTransaction.findUnique({ where: { idempotencyKey: holdKey(intent) }, select: { id: true } });
        if (hold) await refundCredits({ amount: cost, reference: `watch-capture:${monitor.id}:${captureKey}`, intent, actorAuthUserId: monitor.userId });
      }
      const cadenceHours = normalizeWatchCadence(monitor.cadenceHours) ?? 168;
      await prisma.publicProfileMonitor.updateMany({
        where: { id: monitor.id, captureState: { in: ["SETTLEMENT_PENDING", "REFUND_PENDING"] }, lastCaptureKey: captureKey },
        data: {
          captureState: "IDLE",
          claimToken: null,
          claimedAt: null,
          activeCaptureCost: null,
          lastError: null,
          nextCaptureAt: monitor.enabled ? nextCaptureAt(monitor.lastCapturedAt ?? now, cadenceHours) : null,
        },
      });
    } catch (error) {
      await prisma.publicProfileMonitor.updateMany({
        where: { id: monitor.id, captureState: { in: ["SETTLEMENT_PENDING", "REFUND_PENDING"] }, lastCaptureKey: captureKey },
        data: { lastError: sanitizedWatchError(error) },
      });
    }
  }
}

export async function processDuePublicProfileSnapshots(now = new Date()) {
  await reconcilePendingWatchSettlements(now);
  const staleClaimBefore = new Date(now.getTime() - 15 * 60 * 1000);
  const staleMonitors = await prisma.publicProfileMonitor.findMany({
    where: { captureState: "PROCESSING", claimedAt: { lt: staleClaimBefore } },
    select: { id: true, nextCaptureAt: true, cadenceHours: true },
  });
  for (const staleMonitor of staleMonitors) {
    const cadenceHours = normalizeWatchCadence(staleMonitor.cadenceHours) ?? 168;
    const captureKey = watchCaptureKey(staleMonitor.id, staleMonitor.nextCaptureAt ?? now, cadenceHours);
    const snapshot = await prisma.publicProfileSnapshot.findUnique({ where: { captureKey }, select: { id: true } });
    await prisma.publicProfileMonitor.updateMany({
      where: { id: staleMonitor.id, captureState: "PROCESSING", claimedAt: { lt: staleClaimBefore } },
      data: {
        captureState: snapshot ? "SETTLEMENT_PENDING" : "REFUND_PENDING",
        claimToken: null,
        claimedAt: null,
        lastCaptureKey: captureKey,
        nextCaptureAt: null,
        lastError: snapshot ? "Previous capture persisted; credit settlement requires reconciliation." : "Previous capture lease expired; credit refund requires reconciliation.",
      },
    });
  }

  const workerId = `watch-worker:${randomUUID()}`;
  const store = {
    claimDueMonitor: async (input: { now: Date; workerId: string }) => {
      const candidate = await prisma.publicProfileMonitor.findFirst({
        where: { enabled: true, captureState: "IDLE", nextCaptureAt: { lte: input.now } },
        orderBy: { nextCaptureAt: "asc" },
      });
      if (!candidate) return null;

      let target: ReturnType<typeof normalizeWatchTarget>;
      try {
        target = normalizeWatchTarget(candidate.platform as WatchPlatform, candidate.profileUrl);
      } catch (error) {
        await prisma.publicProfileMonitor.updateMany({
          where: { id: candidate.id, captureState: "IDLE" },
          data: { lastError: sanitizedWatchError(error), nextCaptureAt: new Date(input.now.getTime() + 24 * 60 * 60 * 1000) },
        });
        return null;
      }

      const cadenceHours = normalizeWatchCadence(candidate.cadenceHours) ?? 168;
      const captureKey = watchCaptureKey(candidate.id, candidate.nextCaptureAt ?? input.now, cadenceHours);
      const existingCapture = await prisma.publicProfileSnapshot.findUnique({
        where: { captureKey },
        select: { id: true },
      });
      if (existingCapture) {
        await prisma.publicProfileMonitor.updateMany({
          where: { id: candidate.id, captureState: "IDLE" },
          data: { nextCaptureAt: nextCaptureAt(input.now, cadenceHours), lastError: null },
        });
        return null;
      }

      const claimToken = `${input.workerId}:${randomUUID()}`;
      const claimed = await prisma.publicProfileMonitor.updateMany({
        where: { id: candidate.id, enabled: true, captureState: "IDLE", nextCaptureAt: { lte: input.now } },
        data: { captureState: "PROCESSING", claimToken, claimedAt: input.now },
      });
      if (claimed.count !== 1) return null;

      const workspace = await getOrCreatePersonalWorkspace(candidate.userId);
      const entitlement = await prisma.entitlementSnapshot.findFirst({
        where: { workspaceId: workspace.dbId },
        orderBy: { validFrom: "desc" },
      });
      const captureCost = entitlement?.watchCreditsPerRequest ?? 1;
      const costRecorded = await prisma.publicProfileMonitor.updateMany({
        where: { id: candidate.id, captureState: "PROCESSING", claimToken },
        data: { activeCaptureCost: captureCost },
      });
      if (costRecorded.count !== 1) return null;
      return {
        monitorId: candidate.id,
        workspaceId: workspace.dbId,
        captureKey,
        target,
        reelLimit: candidate.reelLimit,
        costCredits: captureCost,
        claimToken,
      };
    },
    persistSnapshot: async (input: { monitor: { monitorId: string; captureKey: string; claimToken: string }; result: WatchCaptureResult }) => {
      const monitor = await prisma.publicProfileMonitor.findUniqueOrThrow({ where: { id: input.monitor.monitorId } });
      if (!monitor.enabled || monitor.captureState !== "PROCESSING" || monitor.claimToken !== input.monitor.claimToken) {
        throw new Error("Watch monitor was paused or claim expired");
      }
      const providerCostEstimate = watchProviderCostEstimate(monitor.platform, monitor.reelLimit);
      const metrics = captureMetrics(input.result);
      const previous = await prisma.publicProfileSnapshot.findFirst({
        where: { monitorId: monitor.id, captureKey: { not: input.monitor.captureKey } },
        orderBy: { capturedAt: "desc" },
        select: { capturedAt: true, followerCount: true, followingCount: true, postCount: true, reelsCollected: true, totalViews: true, medianViews: true, visibleInteractions: true, visibleInteractionRate: true },
      });
      const delta = buildSnapshotDelta({
        capturedAt: input.result.capturedAt,
        current: metrics,
        previous: previous ? { capturedAt: previous.capturedAt, metrics: previous } : null,
      });
      await prisma.publicProfileSnapshot.upsert({
        where: { captureKey: input.monitor.captureKey },
        create: {
          monitorId: monitor.id,
          captureKey: input.monitor.captureKey,
          capturedAt: input.result.capturedAt,
          provider: input.result.provider,
          providerCostEstimate: new Prisma.Decimal(providerCostEstimate),
          sourceUrls: input.result.sourceUrls,
          ...metrics,
          deltaJson: delta as object,
        },
        update: {
          capturedAt: input.result.capturedAt,
          provider: input.result.provider,
          providerCostEstimate: new Prisma.Decimal(providerCostEstimate),
          sourceUrls: input.result.sourceUrls,
          ...metrics,
          deltaJson: delta as object,
        },
      });
    },
    markCompleted: async (input: { monitor: { monitorId: string; captureKey: string; claimToken: string }; result: WatchCaptureResult }) => {
      const monitor = await prisma.publicProfileMonitor.findUniqueOrThrow({ where: { id: input.monitor.monitorId } });
      const cadenceHours = normalizeWatchCadence(monitor.cadenceHours) ?? 168;
      await prisma.publicProfileMonitor.updateMany({
        where: { id: monitor.id, captureState: "PROCESSING", claimToken: input.monitor.claimToken },
        data: {
          captureState: "IDLE",
          claimToken: null,
          claimedAt: null,
          activeCaptureCost: null,
          provider: input.result.provider,
          providerCostEstimate: new Prisma.Decimal(watchProviderCostEstimate(monitor.platform, monitor.reelLimit)),
          lastCapturedAt: input.result.capturedAt,
          lastCaptureKey: input.monitor.captureKey,
          nextCaptureAt: monitor.enabled ? nextCaptureAt(input.result.capturedAt, cadenceHours) : null,
          lastError: null,
        },
      });
    },
    markFailed: async (failure: { monitorId: string; captureKey: string; claimToken: string; message: string }) => {
      await prisma.publicProfileMonitor.updateMany({
        where: { id: failure.monitorId, captureState: "PROCESSING", claimToken: failure.claimToken },
        data: {
          captureState: "IDLE",
          claimToken: null,
          claimedAt: null,
          activeCaptureCost: null,
          lastError: sanitizedWatchError(new Error(failure.message)),
          nextCaptureAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        },
      });
    },
    markSettlementPending: async (failure: { monitorId: string; captureKey: string; claimToken: string; message: string; capturedAt?: Date }) => {
      const monitor = await prisma.publicProfileMonitor.findUniqueOrThrow({ where: { id: failure.monitorId } });
      const capturedAt = failure.capturedAt ?? now;
      const cadenceHours = normalizeWatchCadence(monitor.cadenceHours) ?? 168;
      await prisma.publicProfileMonitor.updateMany({
        where: { id: failure.monitorId, captureState: "PROCESSING", claimToken: failure.claimToken },
        data: {
          captureState: "SETTLEMENT_PENDING",
          claimToken: null,
          claimedAt: null,
          lastCapturedAt: capturedAt,
          lastCaptureKey: failure.captureKey,
          lastError: "Watch capture succeeded; credit settlement is pending reconciliation.",
          nextCaptureAt: monitor.enabled ? nextCaptureAt(capturedAt, cadenceHours) : null,
        },
      });
    },
  };

  const credits = {
    hold: async (input: { workspaceId: string; amount: number; intent: string }) => {
      const result = await holdCredits({
        internalWorkspaceId: input.workspaceId,
        amount: input.amount,
        reference: `watch-capture:${input.intent}`,
        idempotencyKey: `${input.intent}:hold`,
      });
      return { replayed: result.replayed };
    },
    finalize: async (input: { workspaceId: string; amount: number; intent: string }) => {
      await finalizeCredits({ amount: input.amount, reference: `watch-capture:${input.intent}`, intent: input.intent });
    },
    refund: async (input: { workspaceId: string; amount: number; intent: string }) => {
      await refundCredits({ amount: input.amount, reference: `watch-capture:${input.intent}`, intent: input.intent });
    },
  };

  const provider = {
    fetch: async (input: { target: ReturnType<typeof normalizeWatchTarget>; limit: number }) => {
      const auditData = await fetchSocialAudit(input.target.platform, { url: input.target.canonicalUrl, limit: input.limit });
      const metrics = snapshotMetrics(auditData);
      const serializableMetrics = Object.fromEntries(Object.entries(metrics).filter(([, value]) => value !== undefined));
      return {
        provider: auditData.profile.provider,
        capturedAt: now,
        sourceUrls: auditData.videos.map((video) => video.url).filter(Boolean),
        metrics: serializableMetrics,
      } satisfies WatchCaptureResult;
    },
  };

  let processed = 0;
  for (let index = 0; index < 10; index += 1) {
    const outcome = await executeDueWatchCapture({ now, workerId, store, credits, provider });
    if (outcome.status === "SKIPPED") break;
    processed += 1;
  }
  return processed;
}

export function buildPublicSnapshotMetrics(auditData: NormalizedSocialAuditResult) {
  return snapshotMetrics(auditData);
}
