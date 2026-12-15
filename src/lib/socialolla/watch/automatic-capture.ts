import type { WatchTargetIdentity } from "./target-identity";

export type { WatchTargetIdentity } from "./target-identity";

export type WatchCaptureResult = {
  provider: string;
  capturedAt: Date;
  sourceUrls: string[];
  metrics: Record<string, number | string | boolean | null>;
};

export type DueWatchMonitor = {
  monitorId: string;
  workspaceId: string;
  captureKey: string;
  target: WatchTargetIdentity;
  reelLimit: number;
  costCredits: number;
  claimToken: string;
};

export type WatchCaptureFailure = {
  monitorId: string;
  captureKey: string;
  message: string;
  claimToken: string;
  capturedAt?: Date;
};

export interface WatchCaptureStore {
  claimDueMonitor(input: { now: Date; workerId: string }): Promise<DueWatchMonitor | null>;
  persistSnapshot(input: { monitor: DueWatchMonitor; result: WatchCaptureResult }): Promise<void>;
  markCompleted(input: { monitor: DueWatchMonitor; result: WatchCaptureResult }): Promise<void>;
  markFailed(input: WatchCaptureFailure): Promise<void>;
  markSettlementPending(input: WatchCaptureFailure): Promise<void>;
}

export interface WatchCreditLedger {
  hold(input: { workspaceId: string; amount: number; intent: string }): Promise<{ replayed: boolean }>;
  finalize(input: { workspaceId: string; amount: number; intent: string }): Promise<void>;
  refund(input: { workspaceId: string; amount: number; intent: string }): Promise<void>;
}

export interface WatchProvider {
  fetch(input: { target: WatchTargetIdentity; limit: number; idempotencyKey: string }): Promise<WatchCaptureResult>;
}

export type WatchCaptureOutcome =
  | { status: "SKIPPED" }
  | { status: "COMPLETED"; monitorId: string; captureKey: string; replayedHold: boolean }
  | { status: "FAILED"; monitorId: string; captureKey: string; refunded: boolean; error: string }
  | { status: "SETTLEMENT_PENDING"; monitorId: string; captureKey: string; error: string };

function captureIntent(monitor: DueWatchMonitor): string {
  return `so:watch-capture:${monitor.monitorId}:${monitor.captureKey}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Watch capture failed";
}

function validateCaptureResult(result: WatchCaptureResult): void {
  if (!result.provider.trim() || !(result.capturedAt instanceof Date) || Number.isNaN(result.capturedAt.getTime())) {
    throw new Error("Watch provider returned an invalid capture envelope");
  }
  if (!Array.isArray(result.sourceUrls) || result.sourceUrls.some((url) => {
    try {
      const parsed = new URL(url);
      return parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "";
    } catch {
      return true;
    }
  })) {
    throw new Error("Watch provider returned an invalid source URL");
  }
}

export async function executeDueWatchCapture(input: {
  now: Date;
  workerId: string;
  store: WatchCaptureStore;
  credits: WatchCreditLedger;
  provider: WatchProvider;
}): Promise<WatchCaptureOutcome> {
  const monitor = await input.store.claimDueMonitor({ now: input.now, workerId: input.workerId });
  if (!monitor) return { status: "SKIPPED" };
  if (!Number.isSafeInteger(monitor.costCredits) || monitor.costCredits <= 0) {
    const failure = { monitorId: monitor.monitorId, captureKey: monitor.captureKey, claimToken: monitor.claimToken, message: "Invalid Watch credit cost" };
    await input.store.markFailed(failure);
    return { status: "FAILED", ...failure, refunded: false, error: failure.message };
  }

  const intent = captureIntent(monitor);
  let providerSucceeded = false;
  let snapshotPersisted = false;
  try {
    const hold = await input.credits.hold({ workspaceId: monitor.workspaceId, amount: monitor.costCredits, intent });
    const result = await input.provider.fetch({ target: monitor.target, limit: monitor.reelLimit, idempotencyKey: intent });
    providerSucceeded = true;
    validateCaptureResult(result);
    await input.store.persistSnapshot({ monitor, result });
    snapshotPersisted = true;
    await input.credits.finalize({ workspaceId: monitor.workspaceId, amount: monitor.costCredits, intent });
    await input.store.markCompleted({ monitor, result });
    return { status: "COMPLETED", monitorId: monitor.monitorId, captureKey: monitor.captureKey, replayedHold: hold.replayed };
  } catch (error) {
    const failure = { monitorId: monitor.monitorId, captureKey: monitor.captureKey, claimToken: monitor.claimToken, message: errorMessage(error) };
    if (providerSucceeded && snapshotPersisted) {
      await input.store.markSettlementPending(failure);
      return { status: "SETTLEMENT_PENDING", ...failure, error: failure.message };
    }
    let refunded = false;
    try {
      await input.credits.refund({ workspaceId: monitor.workspaceId, amount: monitor.costCredits, intent });
      refunded = true;
    } catch {
      // Keep the failed outcome honest; reconciliation can surface a ledger
      // failure rather than claiming a refund was confirmed.
    }
    await input.store.markFailed(failure);
    return { status: "FAILED", ...failure, refunded, error: failure.message };
  }
}
