import { describe, expect, it } from "vitest";
import { buildSnapshotDelta } from "./snapshot-delta";

describe("Watch snapshot report deltas", () => {
  it("records an explicit baseline when no prior capture exists", () => {
    const delta = buildSnapshotDelta({ capturedAt: new Date("2026-08-22T00:00:00.000Z"), current: { totalViews: 10 } });
    expect(delta).toMatchObject({ hasBaseline: false, metrics: { totalViews: { before: null, after: 10, delta: null } } });
  });

  it("compares repeated captures without inventing missing metrics", () => {
    const delta = buildSnapshotDelta({
      capturedAt: new Date("2026-08-29T00:00:00.000Z"),
      current: { followerCount: 110, totalViews: 150, visibleInteractionRate: 0.2 },
      previous: { capturedAt: new Date("2026-08-22T00:00:00.000Z"), metrics: { followerCount: 100, totalViews: 90 } },
    });
    expect(delta).toMatchObject({
      hasBaseline: true,
      previousCapturedAt: "2026-08-22T00:00:00.000Z",
      metrics: {
        followerCount: { before: 100, after: 110, delta: 10 },
        totalViews: { before: 90, after: 150, delta: 60 },
        visibleInteractionRate: { before: null, after: 0.2, delta: null },
      },
    });
  });
});
