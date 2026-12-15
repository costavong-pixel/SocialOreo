export type WatchPlatform = "instagram" | "tiktok";

export type WatchTargetIdentity = {
  platform: WatchPlatform;
  accountId: string;
  canonicalUrl: string;
};

export class WatchTargetValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WatchTargetValidationError";
  }
}

const HOSTS: Record<WatchPlatform, ReadonlySet<string>> = {
  instagram: new Set(["instagram.com", "www.instagram.com"]),
  tiktok: new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com"]),
};

function normalizeAccountId(value: string): string {
  const accountId = value.trim().replace(/^@/, "");
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(accountId) || accountId === "." || accountId === "..") {
    throw new WatchTargetValidationError("Social account identity is invalid");
  }
  return accountId;
}

export function normalizeWatchTarget(platform: WatchPlatform, input: string): WatchTargetIdentity {
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    throw new WatchTargetValidationError("Enter a valid social account URL");
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port || !HOSTS[platform].has(hostname)) {
    throw new WatchTargetValidationError("Only reviewed HTTPS social account URLs are supported");
  }
  if (parsed.search || parsed.hash) {
    throw new WatchTargetValidationError("Social account URLs may not contain query strings or fragments");
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  const accountSegment = platform === "tiktok" ? segments[0]?.replace(/^@/, "") : segments[0];
  if (!accountSegment || (platform === "instagram" && segments.length !== 1) || (platform === "tiktok" && segments.length !== 1)) {
    throw new WatchTargetValidationError("Use a public social account profile URL");
  }
  const accountId = normalizeAccountId(accountSegment);
  return {
    platform,
    accountId,
    canonicalUrl: platform === "tiktok"
      ? `https://www.tiktok.com/@${accountId}`
      : `https://www.instagram.com/${accountId}/`,
  };
}
