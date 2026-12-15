import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getVerifiedSessionUser } from "@/lib/auth/current-user";
import { isAuthIdentityCollisionError, syncUserFromAuth0 } from "@/lib/auth/sync-user";
import { prisma } from "@/lib/db/prisma";
import { getInstagramPublishingConfig, INSTAGRAM_PUBLISHING_SCOPES } from "@/lib/instagram-publishing/config";
import { assertProfessionalAccount, exchangeInstagramPublishingAuthorizationCode, getInstagramPublishingProfile } from "@/lib/instagram-publishing/client";
import { verifyInstagramOAuthState } from "@/lib/instagram-insights/oauth";
import { encryptInstagramToken } from "@/lib/instagram-insights/token-crypto";
import { getOrCreatePersonalWorkspace } from "@/lib/socialolla/workspace";

function connectionsUrl(request: NextRequest, state: string) {
  return new URL(`/connections?instagram_publish=${state}`, request.url);
}

export async function GET(request: NextRequest) {
  const authUser = await getVerifiedSessionUser();
  const config = getInstagramPublishingConfig();
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  if (!authUser || !config || !code) return NextResponse.redirect(connectionsUrl(request, "failed"));
  let user: { id: string };
  try {
    user = await syncUserFromAuth0({ id: authUser.id, email: authUser.email });
  } catch (error) {
    if (isAuthIdentityCollisionError(error)) return NextResponse.redirect(connectionsUrl(request, "identity_conflict"));
    throw error;
  }
  if (!verifyInstagramOAuthState(request.cookies.get("socialoreo_instagram_publish_oauth")?.value, state, user.id)) {
    return NextResponse.redirect(connectionsUrl(request, "invalid_state"));
  }
  try {
    const token = await exchangeInstagramPublishingAuthorizationCode(config, code);
    const profile = await getInstagramPublishingProfile(config, token.access_token);
    assertProfessionalAccount(profile.account_type);
    const workspace = await getOrCreatePersonalWorkspace(user.id);
    const existing = await prisma.destination.findFirst({ where: { workspaceId: workspace.dbId, platform: "instagram", platformUserId: profile.id } });
    const tokenCiphertext = encryptInstagramToken(token.access_token, config.tokenEncryptionKey);
    const tokenExpiresAt = token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null;
    if (existing) {
      await prisma.destination.update({
        where: { id: existing.id },
        data: { label: profile.username ? `@${profile.username}` : "Instagram", accountLabel: profile.username ? `@${profile.username}` : null, status: "CONNECTED", providerDisabled: true, accessTokenCiphertext: tokenCiphertext, accessTokenExpiresAt: tokenExpiresAt, scopes: [...INSTAGRAM_PUBLISHING_SCOPES] },
      });
    } else {
      await prisma.destination.create({
        data: { externalId: `dst_${randomBytes(12).toString("base64url")}`, workspaceId: workspace.dbId, label: profile.username ? `@${profile.username}` : "Instagram", accountLabel: profile.username ? `@${profile.username}` : null, platform: "instagram", platformUserId: profile.id, status: "CONNECTED", providerDisabled: true, accessTokenCiphertext: tokenCiphertext, accessTokenExpiresAt: tokenExpiresAt, scopes: [...INSTAGRAM_PUBLISHING_SCOPES] },
      });
    }
    const response = NextResponse.redirect(connectionsUrl(request, "connected"));
    response.cookies.delete("socialoreo_instagram_publish_oauth");
    return response;
  } catch {
    return NextResponse.redirect(connectionsUrl(request, "failed"));
  }
}
