import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { getOrCreatePersonalWorkspace } from "@/lib/socialolla/workspace";
import { createPostService } from "@/lib/socialolla/content-factory/post-service";
import { adaptPlatformDraft } from "@/lib/socialolla/publishing/platform-adaptation";
import { enqueuePublishJob } from "@/lib/socialolla/publishing/job-service";

function newPostRequestExternalId(): string {
  return `req_${randomBytes(12).toString("base64url")}`;
}

function newPostDestinationExternalId(): string {
  return `pdst_${randomBytes(12).toString("base64url")}`;
}

function uniqueDestinationRefs(input: { destinationExternalId?: string; destinationExternalIds?: readonly string[] }): string[] {
  return [...new Set([input.destinationExternalId, ...(input.destinationExternalIds ?? [])].map((value) => value?.trim()).filter((value): value is string => Boolean(value)))];
}

function assertValidTimeZone(timezone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
  } catch {
    throw new Error("Invalid timezone");
  }
}

/**
 * Slice C — Post customer flow server actions (provider-disabled).
 * Create from topic/offer/product/link with profile+destination selection,
 * persist the request + platform variants + first occurrence, then edit,
 * approve and provider-disabled schedule. No live transport.
 */
export async function createPostRequest(input: {
  authUserId: string;
  destinationExternalId?: string;
  destinationExternalIds?: readonly string[];
  mediaAssetIds?: readonly string[];
  profileExternalId?: string;
  language: string;
  requestedCount: number;
  contentIntent?: string;
  confirmed: boolean;
}) {
  const destinationRefs = uniqueDestinationRefs(input);
  if (destinationRefs.length === 0) throw new Error("At least one destination is required");
  const service = createPostService();
  const primaryDestinationRef = destinationRefs[0];
  const preview = await service.preview(input.authUserId, primaryDestinationRef, input.requestedCount);
  if (!preview.batchAvailable) throw new Error("Insufficient credits");
  const workspace = await getOrCreatePersonalWorkspace(input.authUserId);
  const entitlement = await prisma.entitlementSnapshot.findFirst({
    where: { workspaceId: workspace.dbId },
    orderBy: { validFrom: "desc" },
  });
  const maxDestinations = entitlement?.maxDestinations ?? 1;
  if (destinationRefs.length > maxDestinations) throw new Error(`This plan allows at most ${maxDestinations} destinations`);
  const destinations = await Promise.all(destinationRefs.map((externalId) => prisma.destination.findFirst({
    where: { externalId, workspace: { ownerUserId: input.authUserId } },
  })));
  if (destinations.some((destination) => !destination)) throw new Error("Destination not found for this workspace");
  const ownedDestinations = destinations.filter((destination): destination is NonNullable<typeof destination> => Boolean(destination));
  const mediaAssetIds = [...new Set((input.mediaAssetIds ?? []).map((value) => value.trim()).filter(Boolean))];
  if (mediaAssetIds.length > 0) {
    const ownedMedia = await prisma.mediaAsset.findMany({ where: { externalId: { in: mediaAssetIds }, workspaceId: workspace.dbId, status: "READY" }, select: { externalId: true } });
    if (ownedMedia.length !== mediaAssetIds.length) throw new Error("One or more media assets are not available for this workspace");
  }
  const { intentKey } = await import("@/lib/socialolla/credits/batch-service");
  const intent = intentKey(workspace.id, primaryDestinationRef, input.contentIntent ?? "post");
  const request = await service.execute({
    authUserId: input.authUserId,
    destinationExternalId: primaryDestinationRef,
    profileExternalId: input.profileExternalId,
    language: input.language,
    requestedCount: input.requestedCount,
    confirmed: input.confirmed,
    contentIntent: input.contentIntent,
  });

  const postRequest = await prisma.postRequest.create({
    data: {
      externalId: newPostRequestExternalId(),
      workspaceId: workspace.dbId,
      destinationRef: primaryDestinationRef,
      profileRef: input.profileExternalId,
      language: input.language,
      status: "REVIEW",
      intentKey: intent,
      cfRequestRef: request.id,
    },
  });

  const variantsByPlatform = new Map<string, { id: string }>();
  for (const destination of ownedDestinations) {
    const platform = destination.platform.trim().toLowerCase();
    let variant = variantsByPlatform.get(platform);
    if (!variant) {
      const adapted = adaptPlatformDraft(platform, {
        title: `Draft title (${input.language})`,
        caption: `Provider-disabled draft caption for destination in ${input.language}.`,
        hashtags: [],
        cta: "Learn more",
        language: input.language,
      });
      const createdVariant = await prisma.postVariant.create({
        data: {
          postRequestId: postRequest.id,
          platform: adapted.platform,
          title: adapted.title,
          caption: adapted.caption,
          hashtags: [...adapted.hashtags],
          cta: adapted.cta,
          characterLimit: adapted.characterLimit,
          variantLocale: adapted.variantLocale,
          mediaAssetIds,
        },
        select: { id: true },
      });
      variant = { id: createdVariant.id };
      variantsByPlatform.set(platform, variant);
    }
    await prisma.postDestination.create({
      data: {
        externalId: newPostDestinationExternalId(),
        postRequestId: postRequest.id,
        destinationId: destination.id,
        variantId: variant.id,
        platform,
        status: "PENDING",
        timezone: "UTC",
      },
    });
  }

  await prisma.postOccurrence.create({
    data: {
      postRequestId: postRequest.id,
      kind: "FIRST",
      status: "LIGHT_DRAFT",
      destinationRef: primaryDestinationRef,
    },
  });

  return { postRequestId: postRequest.externalId, cfRequestId: request.id, status: "REVIEW", destinationExternalIds: destinationRefs };
}

export async function updatePostVariant(input: {
  authUserId: string;
  postRequestExternalId: string;
  variantId?: string;
  title: string;
  caption?: string;
  hashtags?: string[];
  cta?: string;
  isFinal?: boolean;
}) {
  const workspace = await getOrCreatePersonalWorkspace(input.authUserId);
  const postRequest = await prisma.postRequest.findFirst({
    where: { externalId: input.postRequestExternalId, workspaceId: workspace.dbId },
  });
  if (!postRequest) throw new Error("Post request not found");
  const variant = await prisma.postVariant.findFirst({ where: { id: input.variantId, postRequestId: postRequest.id } })
    ?? (!input.variantId ? await prisma.postVariant.findFirst({ where: { postRequestId: postRequest.id } }) : null);
  if (!variant) throw new Error("Variant not found");
  await prisma.postVariant.update({
    where: { id: variant.id },
    data: {
      title: input.title,
      caption: input.caption,
      hashtags: input.hashtags ?? [],
      cta: input.cta,
      isFinal: input.isFinal ?? false,
    },
  });
  return { updated: true };
}

export async function approveAndSchedulePost(input: {
  authUserId: string;
  postRequestExternalId: string;
  scheduleAt: Date;
  timezone: string;
  confirmed: boolean;
}) {
  if (!input.confirmed) throw new Error("Protected action requires exact confirmation");
  if (Number.isNaN(input.scheduleAt.getTime())) throw new Error("Schedule time must be valid");
  assertValidTimeZone(input.timezone);
  const workspace = await getOrCreatePersonalWorkspace(input.authUserId);
  const postRequest = await prisma.postRequest.findFirst({
    where: { externalId: input.postRequestExternalId, workspaceId: workspace.dbId },
  });
  if (!postRequest) throw new Error("Post request not found");
  let destinations = await prisma.postDestination.findMany({
    where: { postRequestId: postRequest.id },
    select: { id: true, externalId: true, destinationId: true, variantId: true, platform: true, publishJobs: { select: { status: true } } },
  });
  if (destinations.length === 0) {
    const destination = await prisma.destination.findFirst({
      where: { externalId: postRequest.destinationRef, workspace: { ownerUserId: input.authUserId } },
    });
    if (!destination) throw new Error("Destination not found for this workspace");
    const fallbackVariant = await prisma.postVariant.findFirst({ where: { postRequestId: postRequest.id, isFinal: true }, select: { id: true } });
    if (!fallbackVariant) throw new Error("No approved final variant");
    const created = await prisma.postDestination.create({
      data: {
        externalId: newPostDestinationExternalId(),
        postRequestId: postRequest.id,
        destinationId: destination.id,
        variantId: fallbackVariant.id,
        platform: destination.platform.trim().toLowerCase(),
        status: "PENDING",
        timezone: input.timezone,
      },
      select: { id: true, externalId: true, destinationId: true, variantId: true, platform: true, publishJobs: { select: { status: true } } },
    });
    destinations = [created];
  }

  const existingNonQueuedJob = destinations.some((destination) => "publishJobs" in destination && destination.publishJobs.some((job) => job.status !== "QUEUED"));
  if (existingNonQueuedJob) throw new Error("This Post has already started or finished execution and cannot be rescheduled");

  const variantIds = [...new Set(destinations.map((destination) => destination.variantId))];
  const finalVariants = await prisma.postVariant.findMany({
    where: { postRequestId: postRequest.id, id: { in: variantIds } },
    select: { id: true, isFinal: true },
  });
  if (finalVariants.length !== variantIds.length || finalVariants.some((candidate) => !candidate.isFinal)) {
    throw new Error("Every destination variant must be reviewed and marked final before scheduling");
  }

  const existingSlot = await prisma.scheduleSlot.findFirst({
    where: { workspaceId: workspace.dbId, postRequestId: postRequest.id, destinationRef: postRequest.destinationRef },
    select: { id: true },
  });
  await prisma.$transaction([
    prisma.postRequest.update({ where: { id: postRequest.id }, data: { status: "SCHEDULED" } }),
    prisma.postOccurrence.updateMany({
      where: { postRequestId: postRequest.id, kind: "FIRST" },
      data: { status: "SCHEDULED", scheduleAt: input.scheduleAt, timezone: input.timezone },
    }),
    prisma.postDestination.updateMany({
      where: { postRequestId: postRequest.id, status: { in: ["PENDING", "QUEUED"] } },
      data: { publishAt: input.scheduleAt, timezone: input.timezone },
    }),
    existingSlot
      ? prisma.scheduleSlot.update({ where: { id: existingSlot.id }, data: { scheduleAt: input.scheduleAt, timezone: input.timezone } })
      : prisma.scheduleSlot.create({ data: { workspaceId: workspace.dbId, postRequestId: postRequest.id, destinationRef: postRequest.destinationRef, scheduleAt: input.scheduleAt, timezone: input.timezone } }),
  ]);
  const jobs = await Promise.all(destinations.map((destination) => enqueuePublishJob({
    authUserId: input.authUserId,
    postRequestExternalId: postRequest.externalId,
    postDestinationExternalId: destination.externalId,
    mode: "SCHEDULED",
    scheduledFor: input.scheduleAt,
    timezone: input.timezone,
  })));
  return { status: "SCHEDULED", jobCount: jobs.length, jobExternalIds: jobs.map((job) => job.externalId) };
}

export async function listPostRequests(authUserId: string) {
  const workspace = await getOrCreatePersonalWorkspace(authUserId);
  return prisma.postRequest.findMany({
    where: { workspaceId: workspace.dbId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      externalId: true,
      destinationRef: true,
      profileRef: true,
      language: true,
      status: true,
      createdAt: true,
      variants: true,
      occurrences: true,
      destinations: {
        select: {
          id: true,
          externalId: true,
          destinationId: true,
          variantId: true,
          platform: true,
          status: true,
          publishAt: true,
          timezone: true,
          publishJobs: {
            select: { id: true, externalId: true, mode: true, status: true, scheduledFor: true, nextAttemptAt: true, attemptCount: true, lastError: true, createdAt: true, updatedAt: true },
          },
          destination: { select: { externalId: true, label: true, platform: true, platformUserId: true, accountLabel: true, status: true, providerDisabled: true } },
          variant: { select: { id: true, platform: true, title: true, caption: true, hashtags: true, cta: true, isFinal: true, variantLocale: true, mediaAssetIds: true } },
        },
      },
    },
    take: 50,
  });
}
