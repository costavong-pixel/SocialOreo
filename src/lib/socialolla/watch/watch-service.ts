import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { getOrCreatePersonalWorkspace } from "@/lib/socialolla/workspace";
import { holdCredits, finalizeCredits, refundCredits, intentKey } from "@/lib/socialolla/credits/batch-service";
import { fetchSocialAudit } from "@/lib/providers/social/provider-router";
import { assertProviderDisabledMode } from "@/lib/providers/social/provider-guard";
import { normalizeWatchTarget } from "@/lib/socialolla/watch/target-identity";

export interface WatchCostPreview {
  estimatedCredits: number;
  batchAvailable: boolean;
}

export interface WatchRunInput {
  authUserId: string;
  profileUrl: string;
  platform: "instagram" | "tiktok";
  confirmed: boolean;
}

function newWatchReportExternalId(): string {
  return `wpr_${randomBytes(12).toString("base64url")}`;
}

/**
 * Watch customer flow (Slice D) — credit-gated and provider-disabled.
 * - exact credit cost preview + explicit confirmation;
 * - HOLD credits, run the provider-disabled fixture, FINALIZE on usable
 *   success, REFUND on failure;
 * - persist a WatchReport;
 * - the live worker stays unwired and the provider chokepoint refuses live
 *   calls unless provider-disabled mode.
 */
export function createWatchService() {
  async function preview(authUserId: string): Promise<WatchCostPreview> {
    const workspace = await getOrCreatePersonalWorkspace(authUserId);
    const entitlement = await prisma.entitlementSnapshot.findFirst({
      where: { workspace: { ownerUserId: authUserId } },
      orderBy: { validFrom: "desc" },
    });
    const estimatedCredits = entitlement?.watchCreditsPerRequest ?? 1;
    const { selectSpendableBatch } = await import("@/lib/socialolla/credits/batch-service");
    const spendable = await selectSpendableBatch(workspace.dbId, estimatedCredits);
    return { estimatedCredits, batchAvailable: spendable !== null };
  }

  async function run(input: WatchRunInput) {
    if (!input.confirmed) throw new Error("Protected action requires exact confirmation");
    assertProviderDisabledMode();
    const target = normalizeWatchTarget(input.platform, input.profileUrl);

    const workspace = await getOrCreatePersonalWorkspace(input.authUserId);
    const entitlement = await prisma.entitlementSnapshot.findFirst({
      where: { workspace: { ownerUserId: input.authUserId } },
      orderBy: { validFrom: "desc" },
    });
    const cost = entitlement?.watchCreditsPerRequest ?? 1;

    const reportExternalId = newWatchReportExternalId();
    // A manual run is a new billable execution even when it targets the same
    // account as a prior run. The report id makes the hold/finalize/refund
    // chain unique per execution instead of permanently replaying one hold.
    const intent = intentKey(workspace.id, `watch:${target.canonicalUrl}`, `basic-profile-analysis:${reportExternalId}`);
    const reference = `watch:${target.canonicalUrl}:${reportExternalId}`;

    let report: { id: string; externalId: string } | undefined;
    let providerSucceeded = false;
    let reportDataPersisted = false;
    try {
      // Hold inside the try so a report-creation failure refunds the hold.
      const hold = await holdCredits({
        internalWorkspaceId: workspace.dbId,
        amount: cost,
        reference,
        idempotencyKey: `${intent}:hold`,
        actorAuthUserId: input.authUserId,
      });
      if (!hold.held) throw new Error("Failed to hold credits");

      report = await prisma.watchReport.create({
        data: {
          externalId: reportExternalId,
          workspaceId: workspace.dbId,
          profileUrl: target.canonicalUrl,
          platform: input.platform,
          status: "RUNNING",
          provider: "provider-disabled",
          creditCost: cost,
        },
      });

      const analysis = await fetchSocialAudit(input.platform, { url: target.canonicalUrl, limit: 30 });
      providerSucceeded = true;
      await prisma.watchReport.update({
        where: { id: report.id },
        data: { reportJson: analysis as object },
      });
      reportDataPersisted = true;
      await finalizeCredits({ amount: cost, reference, intent, actorAuthUserId: input.authUserId });
      await prisma.watchReport.update({
        where: { id: report.id },
        data: { status: "COMPLETED", completedAt: new Date() },
      });
      return { reportExternalId: report.externalId, status: "COMPLETED", analysis };
    } catch (error) {
      if (report && report.id && providerSucceeded && reportDataPersisted) {
        await prisma.watchReport
          .updateMany({
            where: { id: report.id, status: "RUNNING" },
            data: { status: "SETTLEMENT_PENDING" },
          })
          .catch(() => undefined);
      } else if (report && report.id) {
        await prisma.watchReport
          .updateMany({
            where: { id: report.id, status: "RUNNING" },
            data: { status: "FAILED", completedAt: new Date() },
          })
          .catch(() => undefined);
        await refundCredits({ amount: cost, reference, intent, actorAuthUserId: input.authUserId }).catch(() => undefined);
      } else {
        await refundCredits({ amount: cost, reference, intent, actorAuthUserId: input.authUserId }).catch(() => undefined);
      }
      throw error;
    }
  }

  async function list(authUserId: string) {
    const workspace = await getOrCreatePersonalWorkspace(authUserId);
    return prisma.watchReport.findMany({
      where: { workspaceId: workspace.dbId },
      orderBy: { createdAt: "desc" },
      take: 20,
    });
  }

  return { preview, run, list };
}
