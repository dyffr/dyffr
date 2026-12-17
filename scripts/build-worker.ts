import { parentPort } from "node:worker_threads";
import type { WorkerPayload } from "./build-core";
import { buildPackageInto, isWorkerPayload } from "./build-core";
import { loadBaseTsConfig } from "./shared";

if (parentPort === null) {
  process.exit(1);
}
parentPort.on("message", (value: Partial<WorkerPayload>) => {
  if (!isWorkerPayload(value)) return;
  const parsed = loadBaseTsConfig(value.rootDir);
  const outcome = buildPackageInto(value.pkgDir, parsed.options);
  parentPort?.postMessage(outcome);
});
