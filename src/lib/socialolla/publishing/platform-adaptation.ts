import type { PlatformCapabilities } from "./contracts";

export type PublishingPlatform = "instagram" | "tiktok";

export type SourcePostDraft = Readonly<{
  title: string;
  caption: string;
  hashtags: readonly string[];
  cta?: string;
  language: string;
}>;

export type AdaptedPlatformDraft = Readonly<{
  platform: PublishingPlatform;
  title: string;
  caption: string;
  hashtags: readonly string[];
  cta?: string;
  characterLimit: number;
  variantLocale: string;
}>;

const CAPABILITIES: Readonly<Record<PublishingPlatform, PlatformCapabilities>> = {
  instagram: {
    text: true,
    images: true,
    video: true,
    carousel: true,
    firstComment: false,
    repost: false,
    scheduling: true,
    publishNow: true,
    metrics: false,
  },
  tiktok: {
    text: true,
    images: false,
    video: true,
    carousel: false,
    firstComment: false,
    repost: false,
    scheduling: true,
    publishNow: true,
    metrics: false,
  },
};

const CHARACTER_LIMIT = 2200;

function trimToLimit(value: string, limit: number): string {
  return Array.from(value).slice(0, limit).join("").trim();
}

function normalizedHashtags(hashtags: readonly string[]): string[] {
  return hashtags
    .map((tag) => tag.trim())
    .filter(Boolean)
    .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`));
}

export function platformCapabilities(platform: string): PlatformCapabilities | null {
  return platform in CAPABILITIES ? CAPABILITIES[platform as PublishingPlatform] : null;
}

/**
 * Adaptation is intentionally deterministic and provider-neutral. It prepares
 * editable platform variants; it does not publish and does not imply provider
 * support has been verified.
 */
export function adaptPlatformDraft(platform: string, source: SourcePostDraft): AdaptedPlatformDraft {
  if (platform !== "instagram" && platform !== "tiktok") {
    throw new Error(`No reviewed platform adaptation exists for ${platform}`);
  }
  const hashtags = normalizedHashtags(source.hashtags);
  const hashtagText = hashtags.join(" ");
  const body = [source.caption.trim(), source.cta?.trim()].filter(Boolean).join("\n\n");
  const caption = trimToLimit([body, hashtagText].filter(Boolean).join("\n\n"), CHARACTER_LIMIT);
  return {
    platform,
    title: trimToLimit(source.title, CHARACTER_LIMIT),
    caption,
    hashtags,
    cta: source.cta?.trim() || undefined,
    characterLimit: CHARACTER_LIMIT,
    variantLocale: `${source.language}-US`,
  };
}
