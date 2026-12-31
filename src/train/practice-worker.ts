/** A practice worker (practice.ts): plays the stretches it is sent, off the main thread. */

import { GroundJob, GroundSetting, playGround } from "./practice";

import { parentPort, workerData } from "worker_threads";

parentPort?.on("message", (job: GroundJob): void => {
    parentPort?.postMessage(playGround(workerData as GroundSetting, job));
});
