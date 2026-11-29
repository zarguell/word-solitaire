// One manifest-builder worker. Generates a contiguous key range and returns
// the entries; all state is plain JSON so it survives structured cloning.
import { parentPort, workerData } from "node:worker_threads";
import { generate } from "./lib/generate-level.mjs";

const { mode, keys } = workerData;
const results = [];
for (const key of keys) {
  results.push({ key, ...generate(mode, key) });
}
parentPort.postMessage(results);
