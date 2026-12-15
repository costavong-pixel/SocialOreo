import { describe, expect, it, vi } from "vitest";
import { executeDueWatchCapture, type DueWatchMonitor, type WatchCaptureResult } from "./automatic-capture";

const monitor: DueWatchMonitor = {
  monitorId: "monitor_1",
  workspaceId: "workspace_1",
  captureKey: "monitor_1:168:1",
  target: { platform: "instagram", accountId: "creator_1", canonicalUrl: "https://www.instagram.com/creator_1/" },
  reelLimit: 30,
  costCredits: 2,
  claimToken: "claim_1",
};

const result: WatchCaptureResult = {
  provider: "test-provider",
  capturedAt: new Date("2026-08-22T00:00:00.000Z"),
  sourceUrls: ["https://www.instagram.com/p/ABC/"],
  metrics: { views: 100 },
};

function harness(overrides: Partial<{
  claim: DueWatchMonitor | null;
  provider: () => Promise<WatchCaptureResult>;
  finalize: () => Promise<void>;
}> = {}) {
  const events: string[] = [];
  const store = {
    claimDueMonitor: vi.fn(async () => overrides.claim === undefined ? monitor : overrides.claim),
    persistSnapshot: vi.fn(async () => { events.push("persist"); }),
    markCompleted: vi.fn(async () => { events.push("complete"); }),
    markFailed: vi.fn(async () => { events.push("failed"); }),
    markSettlementPending: vi.fn(async () => { events.push("settlement-pending"); }),
  };
  const credits = {
    hold: vi.fn(async () => { events.push("hold"); return { replayed: false }; }),
    finalize: vi.fn(overrides.finalize ?? (async () => { events.push("finalize"); })),
    refund: vi.fn(async () => { events.push("refund"); }),
  };
  const provider = { fetch: vi.fn(overrides.provider ?? (async () => { events.push("provider"); return result; })) };
  return { store, credits, provider, events };
}

describe("automatic Watch capture", () => {
  it("claims, holds, fetches, persists, finalizes, and completes in order", async () => {
    const h = harness();
    const outcome = await executeDueWatchCapture({ now: new Date(), workerId: "worker_1", ...h });
    expect(outcome.status).toBe("COMPLETED");
    expect(h.events).toEqual(["hold", "provider", "persist", "finalize", "complete"]);
    expect(h.provider.fetch).toHaveBeenCalledWith({ target: monitor.target, limit: 30, idempotencyKey: "so:watch-capture:monitor_1:monitor_1:168:1" });
  });

  it("skips a duplicate worker when the claim is already owned", async () => {
    const h = harness({ claim: null });
    await expect(executeDueWatchCapture({ now: new Date(), workerId: "worker_2", ...h })).resolves.toEqual({ status: "SKIPPED" });
    expect(h.credits.hold).not.toHaveBeenCalled();
    expect(h.provider.fetch).not.toHaveBeenCalled();
  });

  it("refunds on provider failure", async () => {
    const h = harness({ provider: async () => { throw new Error("provider timeout"); } });
    const outcome = await executeDueWatchCapture({ now: new Date(), workerId: "worker_1", ...h });
    expect(outcome).toMatchObject({ status: "FAILED", refunded: true, error: "provider timeout" });
    expect(h.events).toEqual(["hold", "refund", "failed"]);
  });

  it("does not claim a refund when the ledger cannot confirm one", async () => {
    const h = harness({ provider: async () => { throw new Error("provider timeout"); } });
    h.credits.refund.mockRejectedValue(new Error("ledger unavailable"));
    const outcome = await executeDueWatchCapture({ now: new Date(), workerId: "worker_1", ...h });
    expect(outcome).toMatchObject({ status: "FAILED", refunded: false, error: "provider timeout" });
  });

  it("refunds an invalid provider envelope", async () => {
    const h = harness({ provider: async () => ({ ...result, sourceUrls: ["http://localhost/internal"] }) });
    const outcome = await executeDueWatchCapture({ now: new Date(), workerId: "worker_1", ...h });
    expect(outcome).toMatchObject({ status: "FAILED", refunded: true });
    expect(h.events).toEqual(["hold", "refund", "failed"]);
  });

  it("does not refund after a successful provider capture when finalization fails", async () => {
    const h = harness();
    h.credits.finalize.mockImplementation(async () => { h.events.push("finalize"); throw new Error("ledger unavailable"); });
    const outcome = await executeDueWatchCapture({ now: new Date(), workerId: "worker_1", ...h });
    expect(outcome).toMatchObject({ status: "SETTLEMENT_PENDING", error: "ledger unavailable" });
    expect(h.events).toEqual(["hold", "provider", "persist", "finalize", "settlement-pending"]);
    expect(h.credits.refund).not.toHaveBeenCalled();
  });
});
