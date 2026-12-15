import { createHash } from "node:crypto";

export const POST_CAPABILITIES = [
  "text", "images", "video", "carousel", "firstComment", "repost", "scheduling", "publishNow", "metrics",
] as const;
export type PostCapability = (typeof POST_CAPABILITIES)[number];
export type PlatformCapabilities = Readonly<{ [Capability in PostCapability]: boolean }>;
/**
 * Publishing receives an owned private-media reference, never a raw user URL.
 * A provider adapter may later exchange this reference for a controlled grant.
 */
export type MediaAsset = Readonly<{
  assetId: string;
  kind: "image" | "video";
  mimeType: string;
  storageKey: string;
  altText?: string;
}>;
export type PostVariantContent = Readonly<{
  text?: string; mediaAssetIds?: readonly string[]; images?: readonly MediaAsset[]; video?: MediaAsset; carousel?: readonly MediaAsset[];
  firstComment?: string; repostOfId?: string;
}>;
export type PostVariant = Readonly<{ id: string; postId: string; platform: string; content: PostVariantContent }>;
export type PostDestination = Readonly<{ id: string; platform: string; label?: string }>;
export type DestinationVariant = Readonly<{ destination: PostDestination; variant: PostVariant }>;
export type Post = Readonly<{ id: string; workspaceId: string; variants: readonly PostVariant[] }>;
export type PublishMode = "publish-now" | "scheduled";
export type PublishJobState = "draft" | "queued" | "running" | "succeeded" | "failed" | "canceled";
export type PublishAttemptState = "pending" | "running" | "succeeded" | "failed";
export type PublishJob = Readonly<{
  id: string; postId: string; destinationId: string; variantId: string; mode: PublishMode;
  scheduledFor?: string; state: PublishJobState; idempotencyKey: string;
}>;
export type PublishAttempt = Readonly<{ id: string; jobId: string; attempt: number; state: PublishAttemptState }>;
export type ProviderReceipt = Readonly<{
  provider: string; externalId?: string; url?: string; publishedAt?: string;
  metadata?: Readonly<Record<string, unknown>>;
}>;
export type ValidationResult = Readonly<{ valid: boolean; errors: readonly string[] }>;

const JOB_TRANSITIONS: Readonly<Record<PublishJobState, readonly PublishJobState[]>> = {
  draft: ["queued", "canceled"], queued: ["running", "canceled"], running: ["succeeded", "failed"],
  succeeded: [], failed: ["queued", "canceled"], canceled: [],
};
const ATTEMPT_TRANSITIONS: Readonly<Record<PublishAttemptState, readonly PublishAttemptState[]>> = {
  pending: ["running", "failed"], running: ["succeeded", "failed"], succeeded: [], failed: ["pending"],
};

export function validateVariantCapabilities(variant: PostVariant, capabilities: PlatformCapabilities): ValidationResult {
  const errors: string[] = [];
  const content = variant.content;
  const require = (capability: PostCapability, condition: boolean, message: string) => {
    if (condition && !capabilities[capability]) errors.push(message);
  };
  require("text", typeof content.text === "string" && content.text.length > 0, "text is not supported");
  require("images", Boolean(content.images?.length), "images are not supported");
  require("video", Boolean(content.video), "video is not supported");
  require("carousel", Boolean(content.carousel?.length), "carousel is not supported");
  require("firstComment", typeof content.firstComment === "string" && content.firstComment.length > 0, "first comment is not supported");
  require("repost", typeof content.repostOfId === "string" && content.repostOfId.length > 0, "repost is not supported");
  return { valid: errors.length === 0, errors };
}

export function validatePublishMode(mode: PublishMode, capabilities: PlatformCapabilities, scheduledFor?: string): ValidationResult {
  const errors: string[] = [];
  if (mode === "publish-now" && !capabilities.publishNow) errors.push("publish-now is not supported");
  if (mode === "scheduled") {
    if (!capabilities.scheduling) errors.push("scheduling is not supported");
    if (!scheduledFor || Number.isNaN(Date.parse(scheduledFor))) errors.push("scheduledFor must be a valid ISO date");
  }
  return { valid: errors.length === 0, errors };
}

export function canTransitionJob(from: PublishJobState, to: PublishJobState): boolean { return JOB_TRANSITIONS[from].includes(to); }
export function canTransitionAttempt(from: PublishAttemptState, to: PublishAttemptState): boolean { return ATTEMPT_TRANSITIONS[from].includes(to); }
export function transitionJob(state: PublishJobState, next: PublishJobState): PublishJobState {
  if (!canTransitionJob(state, next)) throw new Error(`invalid publish job transition: ${state} -> ${next}`);
  return next;
}
export function transitionAttempt(state: PublishAttemptState, next: PublishAttemptState): PublishAttemptState {
  if (!canTransitionAttempt(state, next)) throw new Error(`invalid publish attempt transition: ${state} -> ${next}`);
  return next;
}

export function derivePublishIdempotencyKey(input: Readonly<{
  workspaceId: string; postId: string; destinationId: string; variantId: string;
}>): string {
  const canonical = [input.workspaceId, input.postId, input.destinationId, input.variantId].join("\n");
  const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `so:${input.workspaceId}:publish:${digest}`;
}

const SENSITIVE_KEY = /^(?:access[_-]?token|accessToken|refresh[_-]?token|refreshToken|token|secret|password|authorization|api[_-]?key|apiKey|client[_-]?secret|clientSecret|private[_-]?key|privateKey|cookie|set[_-]?cookie|setCookie|signature|credential|bearer)$/i;
const SENSITIVE_VALUE = /^(?:bearer\s+|sk-|pk-)[^\s]+$/i;
function sanitizeValue(value: unknown, key?: string): unknown {
  if (key && SENSITIVE_KEY.test(key)) return undefined;
  if (typeof value === "string") return SENSITIVE_VALUE.test(value.trim()) ? undefined : value;
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item)).filter((item) => item !== undefined);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      const safeValue = sanitizeValue(childValue, childKey);
      if (safeValue !== undefined) result[childKey] = safeValue;
    }
    return result;
  }
  return value;
}
export function sanitizeProviderReceipt(receipt: ProviderReceipt): ProviderReceipt {
  const metadata = sanitizeValue(receipt.metadata);
  return { ...receipt, metadata: (metadata ?? {}) as Readonly<Record<string, unknown>> };
}
