"use server";

import { createHmac } from "node:crypto";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";

import { getSessionUser, getVerifiedSessionUser } from "@/lib/auth/current-user";
import { isAuthIdentityCollisionError, syncUserFromAuth0 } from "@/lib/auth/sync-user";
import { requireAdminByAuthUserId } from "@/lib/auth/roles";
import { getOrCreatePersonalWorkspace } from "@/lib/socialolla/workspace";
import { proposeProfile, confirmProfile, addSandboxDestination, createFirstPostAndPlan } from "@/lib/socialolla/onboarding/onboarding-actions";
import { createPostRequest, updatePostVariant, approveAndSchedulePost, listPostRequests } from "@/lib/socialolla/post/post-actions";
import { cancelPublishJob, reconcilePublishJob } from "@/lib/socialolla/publishing/job-service";
import { createWatchService } from "@/lib/socialolla/watch/watch-service";
import { runFreeDemo, type DemoResult } from "@/lib/socialolla/demo/demo-service";
import { assistantRespond } from "@/lib/socialolla/assistant/assistant-api";
import type { AssistantDomain } from "@/lib/socialolla/assistant/assistant";
import { normalizeLocale } from "@/lib/socialolla/i18n/locales";
import { adminAdjustCredits, adminInspectEntitlement, adminAuditEvents, adminSetLifetimePriceCents } from "@/lib/socialolla/admin/admin-actions";
import { selectSpendableBatch, ensureMonthlyBatch } from "@/lib/socialolla/credits/batch-service";
import { detectMediaMimeType, mediaLimits } from "@/lib/socialolla/media/media";
import { storeOwnedMedia } from "@/lib/socialolla/media/media-service";
import { createLocalPrivateMediaStorage } from "@/lib/socialolla/media/local-storage";

const LOCALE_COOKIE = "so_locale";
const DEMO_VISITOR_COOKIE = "so_demo_visitor";

function signDemoVisitor(token: string): string {
  const secret = process.env.DEMO_VISITOR_SECRET ?? process.env.AUTH0_SECRET;
  if (!secret) throw new Error("Demo visitor signing requires DEMO_VISITOR_SECRET or AUTH0_SECRET.");
  return createHmac("sha256", secret).update(token).digest("base64url").slice(0, 22);
}

async function requireUser() {
  const sessionUser = await getVerifiedSessionUser();
  if (!sessionUser) throw new Error("A verified account is required.");
  // Workspace.ownerUserId references User.id (DB primary key), NOT the Auth0
  // sub. Resolve the session user to the DB User row so every workspace-scoped
  // action satisfies the foreign key (the checkout path already does this via
  // syncUserFromAuth0; the M2 server actions must too).
  try {
    const dbUser = await syncUserFromAuth0({ id: sessionUser.id, email: sessionUser.email });
    return { dbId: dbUser.id, authUserId: dbUser.authUserId, email: dbUser.email };
  } catch (error) {
    if (isAuthIdentityCollisionError(error)) {
      throw new Error("This account needs support review before it can access a workspace.");
    }

    throw error;
  }
}

export type M2DemoResponse =
  | { status: "ok"; reRun: boolean; demo: DemoResult }
  | { status: "already-used"; signedIn: boolean };

export async function m2SetLocale(locale: string) {
  const cookieStore = await cookies();
  const normalized = normalizeLocale(locale);
  cookieStore.set(LOCALE_COOKIE, normalized, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
    secure: process.env.NODE_ENV === "production",
  });
  revalidatePath("/", "layout");
  return { locale: normalized };
}

export async function m2LocaleFromCookie(): Promise<string> {
  const cookieStore = await cookies();
  const stored = cookieStore.get(LOCALE_COOKIE)?.value;
  return stored ? normalizeLocale(stored) : "en-US";
}

export async function m2Workspace() {
  const user = await requireUser();
  return getOrCreatePersonalWorkspace(user.dbId);
}

export async function m2OnboardingPropose(purpose: string) {
  const user = await requireUser();
  return proposeProfile({ authUserId: user.dbId, purpose });
}

export async function m2OnboardingConfirm(input: Omit<Parameters<typeof confirmProfile>[0], "authUserId">) {
  const user = await requireUser();
  return confirmProfile({ ...input, authUserId: user.dbId });
}

export async function m2AddDestination(platform: string, accountLabel: string) {
  const user = await requireUser();
  return addSandboxDestination({ authUserId: user.dbId, platform, accountLabel });
}

export async function m2FirstPostAndPlan(input: { destinationExternalId: string; businessName?: string; topic?: string; language: string }) {
  const user = await requireUser();
  return createFirstPostAndPlan({ authUserId: user.dbId, ...input });
}

export async function m2UploadMedia(formData: FormData) {
  const user = await requireUser();
  const file = formData.get("file");
  if (!file || typeof file !== "object" || !("arrayBuffer" in file) || typeof file.arrayBuffer !== "function") throw new Error("Choose an image or video file");
  const candidate = file as File;
  if (!Number.isSafeInteger(candidate.size) || candidate.size <= 0 || candidate.size > mediaLimits.videoBytes) throw new Error("Media exceeds the size limit");
  const body = new Uint8Array(await candidate.arrayBuffer());
  const detectedMimeType = detectMediaMimeType(body);
  if (!detectedMimeType) throw new Error("Media type could not be verified");
  const kind = detectedMimeType.startsWith("image/") ? "image" : "video";
  const descriptor = await storeOwnedMedia({ authUserId: user.dbId, kind, mimeType: candidate.type || detectedMimeType, detectedMimeType, sizeBytes: body.byteLength, originalName: candidate.name || "upload", body, storage: createLocalPrivateMediaStorage() });
  return { assetId: descriptor.assetId, kind: descriptor.kind, mimeType: descriptor.mimeType };
}

export async function m2CreatePost(input: { destinationExternalId?: string; destinationExternalIds?: readonly string[]; mediaAssetIds?: readonly string[]; language: string; requestedCount: number; contentIntent?: string }) {
  const user = await requireUser();
  return createPostRequest({ authUserId: user.dbId, confirmed: true, ...input });
}

export async function m2UpdateVariant(input: { postRequestExternalId: string; variantId?: string; title: string; caption?: string; hashtags?: string[]; cta?: string; isFinal?: boolean }) {
  const user = await requireUser();
  return updatePostVariant({ authUserId: user.dbId, ...input });
}

export async function m2SchedulePost(input: { postRequestExternalId: string; scheduleAt: string; timezone: string }) {
  const user = await requireUser();
  return approveAndSchedulePost({ authUserId: user.dbId, postRequestExternalId: input.postRequestExternalId, scheduleAt: new Date(input.scheduleAt), timezone: input.timezone, confirmed: true });
}

export async function m2CancelPublishJob(jobId: string) {
  const user = await requireUser();
  return { canceled: await cancelPublishJob({ authUserId: user.dbId, jobId }) };
}

export async function m2ReconcilePublishJob(input: { jobId: string; provider: string; externalId?: string; url?: string; publishedAt?: string; metadata?: Record<string, unknown>; confirmed: boolean }) {
  const user = await requireUser();
  await requireAdminByAuthUserId(user.authUserId);
  if (!input.externalId?.trim()) throw new Error("Provider receipt reconciliation requires an external object id");
  return reconcilePublishJob({ authUserId: user.dbId, jobId: input.jobId, confirmed: input.confirmed, receipt: { provider: input.provider, externalId: input.externalId, url: input.url, publishedAt: input.publishedAt, metadata: input.metadata } });
}

export async function m2ListPosts() {
  const user = await requireUser();
  return listPostRequests(user.dbId);
}

export async function m2WatchPreview() {
  const user = await requireUser();
  return createWatchService().preview(user.dbId);
}

export async function m2RunWatch(profileUrl: string, platform: "instagram" | "tiktok", confirmed = false) {
  const user = await requireUser();
  return createWatchService().run({ authUserId: user.dbId, profileUrl, platform, confirmed });
}

export async function m2WatchReports() {
  const user = await requireUser();
  return createWatchService().list(user.dbId);
}

export async function m2CreditsOverview() {
  const user = await requireUser();
  const workspace = await getOrCreatePersonalWorkspace(user.dbId);
  const entitlement = await import("@/lib/db/prisma").then((m) =>
    m.prisma.entitlementSnapshot.findFirst({ where: { workspace: { ownerUserId: user.dbId } }, orderBy: { validFrom: "desc" } }),
  );
  const batches = await import("@/lib/db/prisma").then((m) => m.prisma.creditBatch.findMany({ where: { workspaceId: workspace.dbId }, orderBy: { createdAt: "desc" } }));
  const transactions = await import("@/lib/db/prisma").then((m) =>
    m.prisma.creditTransaction.findMany({ where: { batch: { workspaceId: workspace.dbId } }, orderBy: { createdAt: "desc" }, take: 50 }),
  );
  const spendable = await selectSpendableBatch(workspace.dbId, 1);
  return {
    workspaceId: workspace.id,
    batches,
    transactions,
    spendableBatchExternalId: spendable?.externalId ?? null,
    entitlement: entitlement
      ? {
          includedMonthlyCredits: entitlement.includedMonthlyCredits,
          postCreditsPerRequest: entitlement.postCreditsPerRequest,
          watchCreditsPerRequest: entitlement.watchCreditsPerRequest,
          maxDestinations: entitlement.maxDestinations,
        }
      : null,
  };
}

export async function m2EnsureMonthlyBatch() {
  const user = await requireUser();
  const workspace = await getOrCreatePersonalWorkspace(user.dbId);
  const entitlement = await import("@/lib/db/prisma").then((m) =>
    m.prisma.entitlementSnapshot.findFirst({ where: { workspace: { ownerUserId: user.dbId } }, orderBy: { validFrom: "desc" } }),
  );
  return ensureMonthlyBatch({ internalWorkspaceId: workspace.dbId, externalWorkspaceId: workspace.id, includedCredits: entitlement?.includedMonthlyCredits ?? 0 });
}

export async function m2Demo(topic: string): Promise<M2DemoResponse> {
  // Guest demo: the visitor key comes from a signed server-set cookie, never a
  // client-supplied value, and never the hardcoded "anon-session". The demo
  // runs once per visitor; signed-in visitors get a limited re-run.
  //
  // The cookie is issued by the /demo server component on first render (not
  // here), so this action is cookie-read-only: mutating cookies inside a Server
  // Action forces Next.js to do a full page re-navigation, which would discard
  // the freshly-returned demo result. Keeping the action read-only avoids that.
  const cookieStore = await cookies();
  const existing = cookieStore.get(DEMO_VISITOR_COOKIE)?.value;
  let visitorKey: string | null = null;
  if (existing) {
    const [token, sig] = existing.split(".");
    if (token && sig && signDemoVisitor(token) === sig) visitorKey = token;
  }

  const signedIn = (await getSessionUser()) !== null;

  if (!visitorKey) return { status: "already-used", signedIn };

  // The visitor token cookie is issued by the /demo server component on render,
  // so a valid token means this is a recognized visitor. Guests get their one
  // free demo; signed-in visitors get a limited re-run so they can try a new
  // topic. One-per-visitor is enforced by the signed token cookie itself.
  return { status: "ok", reRun: signedIn, demo: runFreeDemo({ topic, visitorKey }) };
}

export async function m2RequireAdmin() {
  const user = await getSessionUser();
  if (!user) return { admin: false };
  const ok = await requireAdminByAuthUserId(user.id);
  return { admin: ok };
}

export async function m2AssistantRespond(input: {
  intent: string;
  domain: AssistantDomain;
  providedToken?: string;
  expectedToken?: string;
  preview?: string;
}) {
  // authenticated is always derived from the verified session server-side;
  // a guest (not signed in / unverified) is never treated as authenticated.
  const verified = await getVerifiedSessionUser();
  return assistantRespond({ ...input, authenticated: verified !== null });
}

export async function m2AdminAdjust(targetAuthUserId: string, amount: number, reason: string) {
  const admin = await requireUser();
  // Resolve the target session-style user to its DB User.id (the workspace FK
  // references User.id, not the Auth0 sub). An unregistered sub is created
  // lazily so the admin action always has a workspace to adjust.
  const target = await syncUserFromAuth0({ id: targetAuthUserId, email: targetAuthUserId });
  return adminAdjustCredits({ adminAuthUserId: admin.authUserId, adminDbUserId: admin.dbId, targetAuthUserId, targetDbUserId: target.id, amount, reason });
}

export async function m2AdminInspect() {
  const admin = await requireUser();
  return adminInspectEntitlement(admin.authUserId, admin.dbId);
}

export async function m2AdminAudit() {
  const admin = await requireUser();
  return adminAuditEvents(admin.authUserId, admin.dbId);
}

export async function m2AdminSetLifetimePrice(priceCents: number) {
  const admin = await requireUser();
  return adminSetLifetimePriceCents(admin.authUserId, admin.dbId, priceCents);
}

export async function m2CalendarSlots() {
  const user = await requireUser();
  const workspace = await getOrCreatePersonalWorkspace(user.dbId);
  const prismaMod = await import("@/lib/db/prisma");
  return prismaMod.prisma.scheduleSlot.findMany({
    where: { workspaceId: workspace.dbId },
    orderBy: { scheduleAt: "asc" },
    take: 200,
  });
}

export async function m2WorkspaceSettings() {
  const user = await requireUser();
  return getOrCreatePersonalWorkspace(user.dbId);
}
