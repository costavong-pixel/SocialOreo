import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MediaDescriptor, PrivateMediaStorage } from "./media";

function secret(): string {
  const value = process.env.MEDIA_GRANT_SECRET ?? process.env.AUTH0_SECRET;
  if (!value) throw new Error("Media grant signing is not configured");
  return value;
}

function root(): string {
  return path.resolve(process.env.MEDIA_STORAGE_ROOT ?? path.join(process.cwd(), ".socialolla-media"));
}

function filePath(storageKey: string): string {
  const resolved = path.resolve(root(), storageKey.replace(/\//g, path.sep));
  const rootPrefix = `${root()}${path.sep}`;
  if (!resolved.startsWith(rootPrefix)) throw new Error("Media path escaped storage root");
  return resolved;
}

function signature(assetId: string, expiresAt: number): string {
  return createHmac("sha256", secret()).update(`${assetId}:${expiresAt}`).digest("base64url");
}

export function verifyMediaGrant(assetId: string, expiresAt: number, provided: string): boolean {
  if (!Number.isSafeInteger(expiresAt) || expiresAt < Math.floor(Date.now() / 1000)) return false;
  const expected = signature(assetId, expiresAt);
  const actualBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export function createLocalPrivateMediaStorage(): PrivateMediaStorage & { read(descriptor: MediaDescriptor): Promise<Buffer> } {
  return {
    async put(input) {
      const destination = filePath(input.descriptor.storageKey);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, input.body, { flag: "wx", mode: 0o600 });
      return input.descriptor;
    },
    async createControlledReadGrant(input) {
      if (!Number.isInteger(input.expiresInSeconds) || input.expiresInSeconds < 1 || input.expiresInSeconds > 300) throw new Error("Media read grant lifetime is invalid");
      const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000);
      const base = (process.env.APP_URL ?? process.env.APP_BASE_URL)?.replace(/\/$/, "");
      if (!base) throw new Error("Media grant URL base is not configured");
      const expires = Math.floor(expiresAt.getTime() / 1000);
      const grant = `${base}/api/media/${encodeURIComponent(input.descriptor.assetId)}?expires=${expires}&signature=${encodeURIComponent(signature(input.descriptor.assetId, expires))}`;
      return { grant, expiresAt };
    },
    async read(descriptor) {
      return readFile(filePath(descriptor.storageKey));
    },
  };
}
