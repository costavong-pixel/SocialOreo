import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getOrCreatePersonalWorkspace } from "@/lib/socialolla/workspace";
import { derivePublishIdempotencyKey, sanitizeProviderReceipt } from "./contracts";
import type { ProviderReceipt } from "./contracts";

export const MAX_PUBLISH_ATTEMPTS = 3;

export function publishRetryAt(now: Date, attemptNumber: number): Date {
  const boundedAttempt = Math.max(1, Math.min(MAX_PUBLISH_ATTEMPTS, attemptNumber));
  return new Date(now.getTime() + Math.pow(2, boundedAttempt - 1) * 60 * 1000);
}

function jobExternalId(): string {
  return `pub_${randomUUID().replace(/-/g, "")}`;
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : "Publish attempt failed";
  return message.slice(0, 500).replace(/(?:bearer\s+|token|secret|password|api[_-]?key)[^\s]*/gi, "[redacted]");
}

export async function enqueuePublishJob(input: {
  authUserId: string;
  postRequestExternalId: string;
  postDestinationExternalId: string;
  mode: "NOW" | "SCHEDULED";
  scheduledFor?: Date;
  timezone?: string;
}): Promise<{ id: string; externalId: string; idempotencyKey: string; replayed: boolean }> {
  if (input.mode === "SCHEDULED" && (!input.scheduledFor || Number.isNaN(input.scheduledFor.getTime()))) {
    throw new Error("Scheduled publish requires a valid time");
  }
  const workspace = await getOrCreatePersonalWorkspace(input.authUserId);
  const target = await prisma.postDestination.findFirst({
    where: {
      externalId: input.postDestinationExternalId,
      postRequest: { externalId: input.postRequestExternalId, workspace: { ownerUserId: input.authUserId } },
      destination: { workspace: { ownerUserId: input.authUserId } },
    },
    select: { id: true, postRequestId: true, destinationId: true, variantId: true },
  });
  if (!target) throw new Error("Post destination not found for this workspace");
  const idempotencyKey = derivePublishIdempotencyKey({
    workspaceId: workspace.id,
    postId: target.postRequestId,
    destinationId: target.destinationId,
    variantId: target.variantId,
  });

  const existing = await prisma.publishJob.findUnique({ where: { idempotencyKey }, select: { id: true, externalId: true, idempotencyKey: true, status: true } });
  if (existing) {
    if (existing.status === "QUEUED") {
      await prisma.$transaction([
        prisma.publishJob.update({ where: { id: existing.id }, data: { mode: input.mode, scheduledFor: input.scheduledFor, nextAttemptAt: input.mode === "NOW" ? new Date() : input.scheduledFor } }),
        prisma.postDestination.update({ where: { id: target.id }, data: { publishAt: input.scheduledFor, timezone: input.timezone ?? "UTC", status: "QUEUED" } }),
      ]);
    }
    return { id: existing.id, externalId: existing.externalId, idempotencyKey: existing.idempotencyKey, replayed: true };
  }

  return prisma.$transaction(async (tx) => {
    const replay = await tx.publishJob.findUnique({ where: { idempotencyKey }, select: { id: true, externalId: true, idempotencyKey: true } });
    if (replay) return { ...replay, replayed: true };
    const job = await tx.publishJob.create({
      data: {
        externalId: jobExternalId(),
        postDestinationId: target.id,
        mode: input.mode,
        status: "QUEUED",
        idempotencyKey,
        scheduledFor: input.scheduledFor,
        nextAttemptAt: input.mode === "NOW" ? new Date() : input.scheduledFor,
      },
      select: { id: true, externalId: true, idempotencyKey: true },
    });
    await tx.postDestination.updateMany({
      where: { id: target.id, status: { in: ["PENDING", "QUEUED"] } },
      data: {
        status: "QUEUED",
        publishAt: input.scheduledFor,
        timezone: input.timezone ?? "UTC",
      },
    });
    return { ...job, replayed: false };
  });
}

export async function claimDuePublishJob(input: { now: Date; workerId: string }) {
  return prisma.$transaction(async (tx) => {
    const staleBefore = new Date(input.now.getTime() - 15 * 60 * 1000);
    const staleJobs = await tx.publishJob.findMany({
      where: { status: "PROCESSING", claimedAt: { lt: staleBefore } },
      select: { id: true, postDestinationId: true, providerCallStartedAt: true },
    });
    for (const staleJob of staleJobs) {
      const staleStatus = staleJob.providerCallStartedAt ? ("RECONCILIATION_REQUIRED" as const) : ("QUEUED" as const);
      const recovered = await tx.publishJob.updateMany({
        where: { id: staleJob.id, status: "PROCESSING", claimedAt: { lt: staleBefore } },
        data: {
          status: staleStatus,
          claimToken: null,
          claimedAt: null,
          providerCallStartedAt: null,
          nextAttemptAt: staleStatus === "QUEUED" ? input.now : null,
          lastError: staleStatus === "QUEUED" ? "Previous publish lease expired before provider call." : "Provider call began before the publish lease expired; manual reconciliation is required.",
        },
      });
      // The conditional job update is the ownership check. Never touch the
      // destination when another worker already recovered or reclaimed it.
      if (recovered.count === 1) {
        await tx.publishAttempt.updateMany({
          where: { publishJobId: staleJob.id, status: "PROCESSING" },
          data: { status: "FAILED", finishedAt: input.now, error: staleStatus === "QUEUED" ? "Previous publish lease expired before provider call." : "Provider call began before the publish lease expired; manual reconciliation is required." },
        });
        await tx.postDestination.updateMany({
          where: { id: staleJob.postDestinationId, status: "PROCESSING" },
          data: { status: staleStatus === "QUEUED" ? "QUEUED" : "RECONCILIATION_REQUIRED" },
        });
      }
    }
    const candidate = await tx.publishJob.findFirst({
      where: {
        status: "QUEUED",
        AND: [{ OR: [{nextAttemptAt: null}, { nextAttemptAt: { lte: input.now } }] }, { OR: [{ scheduledFor: null }, { scheduledFor: { lte: input.now } }] }],
      },
      orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
      include: { postDestination: { include: { destination: true, variant: true, postRequest: true } } },
    });
    if (!candidate) return null;
    const claimToken = `${input.workerId}:${randomUUID()}`;
    const claimed = await tx.publishJob.updateMany({
      where: { id: candidate.id, status: "QUEUED" },
      data: { status: "PROCESSING", claimToken, claimedAt: input.now, attemptCount: { increment: 1 }, lastError: null },
    });
    if (claimed.count !== 1) return null;
    const attemptNumber = candidate.attemptCount + 1;
    const attempt = await tx.publishAttempt.create({ data: { publishJobId: candidate.id, attemptNumber, status: "PROCESSING", startedAt: input.now } });
    await tx.postDestination.updateMany({ where: { id: candidate.postDestinationId, status: { in: ["PENDING", "QUEUED"] } }, data: { status: "PROCESSING" } });
    return { job: { ...candidate, status: "PROCESSING" as const, claimToken, attemptCount: attemptNumber }, attempt };
  });
}

export async function markPublishSuccess(input: {
  jobId: string;
  claimToken: string;
  postDestinationId: string;
  attemptNumber: number;
  receipt: ProviderReceipt;
}) {
  const receipt = sanitizeProviderReceipt(input.receipt);
  const metadata = receipt.metadata
    ? (JSON.parse(JSON.stringify(receipt.metadata)) as Prisma.InputJsonValue)
    : undefined;
  return prisma.$transaction(async (tx) => {
    const claimed = await tx.publishJob.updateMany({
      where: { id: input.jobId, status: "PROCESSING", claimToken: input.claimToken },
      data: { status: "PUBLISHED", nextAttemptAt: null, claimedAt: null, claimToken: null, providerCallStartedAt: null, lastError: null },
    });
    if (claimed.count !== 1) {
      const current = await tx.publishJob.findUnique({ where: { id: input.jobId }, select: { status: true } });
      return { published: current?.status === "PUBLISHED", replayed: true };
    }
    await tx.publishAttempt.updateMany({
      where: { publishJobId: input.jobId, attemptNumber: input.attemptNumber, status: "PROCESSING" },
      data: { status: "SUCCEEDED", finishedAt: new Date() },
    });
    await tx.postDestination.updateMany({ where: { id: input.postDestinationId, status: "PROCESSING" }, data: { status: "PUBLISHED" } });
    await tx.providerReceipt.upsert({
      where: { publishJobId: input.jobId },
      create: {
        publishJobId: input.jobId,
        provider: receipt.provider,
        providerObjectId: receipt.externalId,
        url: receipt.url,
        publishedAt: receipt.publishedAt ? new Date(receipt.publishedAt) : null,
        metadata,
      },
      update: {
        provider: receipt.provider,
        providerObjectId: receipt.externalId,
        url: receipt.url,
        publishedAt: receipt.publishedAt ? new Date(receipt.publishedAt) : null,
        metadata,
      },
    });
    return { published: true, replayed: false };
  });
}

export async function markPublishProviderStarted(input: { jobId: string; claimToken: string; startedAt: Date }): Promise<boolean> {
  const result = await prisma.publishJob.updateMany({
    where: { id: input.jobId, status: "PROCESSING", claimToken: input.claimToken },
    data: { providerCallStartedAt: input.startedAt },
  });
  return result.count === 1;
}

export async function markPublishFailure(input: {
  jobId: string;
  claimToken: string;
  postDestinationId: string;
  attemptNumber: number;
  now: Date;
  error: unknown;
  retryable: boolean;
}) {
  return prisma.$transaction(async (tx) => {
    const job = await tx.publishJob.findFirst({ where: { id: input.jobId, status: "PROCESSING", claimToken: input.claimToken }, select: { attemptCount: true } });
    if (!job) return { accepted: false, replayed: true, retryScheduled: false };
    const retryScheduled = input.retryable && job.attemptCount < MAX_PUBLISH_ATTEMPTS;
    await tx.publishAttempt.updateMany({
      where: { publishJobId: input.jobId, attemptNumber: input.attemptNumber, status: "PROCESSING" },
      data: { status: "FAILED", finishedAt: input.now, error: safeError(input.error) },
    });
    await tx.publishJob.updateMany({
      where: { id: input.jobId, status: "PROCESSING", claimToken: input.claimToken },
      data: {
        status: retryScheduled ? "QUEUED" : "FAILED",
        claimToken: null,
        claimedAt: null,
        providerCallStartedAt: null,
        nextAttemptAt: retryScheduled ? publishRetryAt(input.now, job.attemptCount) : null,
        lastError: safeError(input.error),
      },
    });
    await tx.postDestination.updateMany({ where: { id: input.postDestinationId, status: "PROCESSING" }, data: { status: retryScheduled ? "QUEUED" : "FAILED" } });
    return { accepted: true, replayed: false, retryScheduled };
  });
}

/**
 * Owner-confirmed recovery for the only state that cannot be resolved safely
 * from the local database after an external provider response is lost. The
 * owner supplies the provider receipt obtained from that provider; this path
 * never triggers another external publish request.
 */
export async function reconcilePublishJob(input: { authUserId: string; jobId: string; receipt: ProviderReceipt; confirmed: boolean }) {
  if (!input.confirmed) throw new Error("Provider receipt reconciliation requires exact confirmation");
  if (!input.receipt.provider.trim() || !input.receipt.externalId?.trim()) throw new Error("Provider receipt reconciliation requires a provider and external object id");
  const workspace = await getOrCreatePersonalWorkspace(input.authUserId);
  const receipt = sanitizeProviderReceipt(input.receipt);
  const metadata = receipt.metadata
    ? (JSON.parse(JSON.stringify(receipt.metadata)) as Prisma.InputJsonValue)
    : undefined;
  return prisma.$transaction(async (tx) => {
    const job = await tx.publishJob.findFirst({
      where: { id: input.jobId, status: "RECONCILIATION_REQUIRED", postDestination: { postRequest: { workspaceId: workspace.dbId } } },
      select: { id: true, postDestinationId: true },
    });
    if (!job) return { reconciled: false, replayed: true };
    const updated = await tx.publishJob.updateMany({
      where: { id: job.id, status: "RECONCILIATION_REQUIRED" },
      data: { status: "PUBLISHED", claimToken: null, claimedAt: null, providerCallStartedAt: null, nextAttemptAt: null, lastError: null },
    });
    if (updated.count !== 1) return { reconciled: false, replayed: true };
    await tx.publishAttempt.updateMany({
      where: { publishJobId: job.id, status: { in: ["PROCESSING", "FAILED"] } },
      data: { status: "SUCCEEDED", finishedAt: new Date(), error: null },
    });
    await tx.postDestination.updateMany({ where: { id: job.postDestinationId, status: "RECONCILIATION_REQUIRED" }, data: { status: "PUBLISHED" } });
    await tx.providerReceipt.upsert({
      where: { publishJobId: job.id },
      create: { publishJobId: job.id, provider: receipt.provider, providerObjectId: receipt.externalId, url: receipt.url, publishedAt: receipt.publishedAt ? new Date(receipt.publishedAt) : null, metadata },
      update: { provider: receipt.provider, providerObjectId: receipt.externalId, url: receipt.url, publishedAt: receipt.publishedAt ? new Date(receipt.publishedAt) : null, metadata },
    });
    return { reconciled: true, replayed: false };
  });
}

export async function cancelPublishJob(input: { authUserId: string; jobId: string }): Promise<boolean> {
  const workspace = await getOrCreatePersonalWorkspace(input.authUserId);
  const result = await prisma.publishJob.updateMany({
    where: { id: input.jobId, status: "QUEUED", postDestination: { postRequest: { workspaceId: workspace.dbId } } },
    data: { status: "CANCELED", claimToken: null, claimedAt: null },
  });
  if (result.count === 1) {
    await prisma.publishJob.findUnique({ where: { id: input.jobId }, select: { postDestinationId: true } }).then((job) => job && prisma.postDestination.updateMany({ where: { id: job.postDestinationId, status: "QUEUED" }, data: { status: "CANCELED" } }));
  }
  return result.count === 1;
}
