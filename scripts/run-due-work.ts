import { runDueWork } from "@/lib/socialolla/workers/run-due-work";

runDueWork()
  .then((result) => {
    console.log(JSON.stringify({
      workerId: result.workerId,
      published: result.publish.filter((item) => item.status === "PUBLISHED").length,
      failed: result.publish.filter((item) => item.status === "FAILED").length,
      reconciliationRequired: result.publish.filter((item) => item.status === "RECONCILIATION_REQUIRED").length,
      watchProcessed: result.watchProcessed,
    }));
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "Due-work pass failed");
    process.exitCode = 1;
  });
