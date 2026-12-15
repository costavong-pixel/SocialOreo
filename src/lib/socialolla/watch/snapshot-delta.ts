export type SnapshotMetricValues = Readonly<{
  followerCount?: number | null;
  followingCount?: number | null;
  postCount?: number | null;
  reelsCollected?: number | null;
  totalViews?: number | null;
  medianViews?: number | null;
  visibleInteractions?: number | null;
  visibleInteractionRate?: number | null;
}>;

export type SnapshotDelta = Readonly<{
  hasBaseline: boolean;
  capturedAt: string;
  previousCapturedAt?: string;
  metrics: Readonly<Record<string, { before: number | null; after: number | null; delta: number | null }>>;
}>;

const METRIC_KEYS = [
  "followerCount",
  "followingCount",
  "postCount",
  "reelsCollected",
  "totalViews",
  "medianViews",
  "visibleInteractions",
  "visibleInteractionRate",
] as const;

export function buildSnapshotDelta(input: {
  capturedAt: Date;
  current: SnapshotMetricValues;
  previous?: { capturedAt: Date; metrics: SnapshotMetricValues } | null;
}): SnapshotDelta {
  const metrics: Record<string, { before: number | null; after: number | null; delta: number | null }> = {};
  for (const key of METRIC_KEYS) {
    const after = typeof input.current[key] === "number" && Number.isFinite(input.current[key]) ? input.current[key] as number : null;
    const beforeValue = input.previous?.metrics[key];
    const before = typeof beforeValue === "number" && Number.isFinite(beforeValue) ? beforeValue : null;
    metrics[key] = { before, after, delta: before !== null && after !== null ? after - before : null };
  }
  return {
    hasBaseline: Boolean(input.previous),
    capturedAt: input.capturedAt.toISOString(),
    ...(input.previous ? { previousCapturedAt: input.previous.capturedAt.toISOString() } : {}),
    metrics,
  };
}
