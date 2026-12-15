CREATE TYPE "WatchCaptureState" AS ENUM ('IDLE', 'PROCESSING', 'SETTLEMENT_PENDING');

ALTER TABLE "PublicProfileMonitor"
    ADD COLUMN "captureState" "WatchCaptureState" NOT NULL DEFAULT 'IDLE',
    ADD COLUMN "claimToken" TEXT,
    ADD COLUMN "claimedAt" TIMESTAMP(3);

CREATE INDEX "PublicProfileMonitor_captureState_nextCaptureAt_idx" ON "PublicProfileMonitor"("captureState", "nextCaptureAt");
