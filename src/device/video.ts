/**
 * A video of an Android game: the emulator's own screen recording, written as .webm on this machine — in parts, since
 * one recording ends at 180 s — joined into one file by ffmpeg when it is installed (else the first part is the video,
 * the rest beside it). It records real time: with the clock held, the game stands still in it while a decision is made.
 */

import { execFile } from "child_process";
import { existsSync, statSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { Adb } from "./adb";

/** A part ends here, a little before the emulator's own limit, and the next one starts. */
const PART_MS: number = 175_000;
/** A part is written once its recording stops: how long it may take to appear, and to stop growing. */
const SETTLE_MS: number = 10_000;

function sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, ms);
    });
}

/** Waits for a recording's file to be written whole (there, and its size the same twice). */
async function settled(file: string): Promise<boolean> {
    let last: number = -1;
    for (let waited: number = 0; waited < SETTLE_MS; waited += 250) {
        const size: number = existsSync(file) ? statSync(file).size : -1;
        if (size > 0 && size === last) {
            return true;
        }
        last = size;
        await sleep(250);
    }
    return existsSync(file) && statSync(file).size > 0;
}

/** Joins .webm parts into one with ffmpeg (no re-encoding); false when ffmpeg is not there or fails. */
export function joinParts(parts: string[], out: string, ffmpeg: string = "ffmpeg"): Promise<boolean> {
    const list: string = `${out}.parts.txt`;
    writeFileSync(list, parts.map((p: string): string => `file '${p.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
    return new Promise<boolean>((resolve: (ok: boolean) => void): void => {
        execFile(ffmpeg, ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", out], { timeout: 120_000 }, (err: Error | null): void => {
            try {
                unlinkSync(list);
            } catch {
                // Gone already.
            }
            resolve(!err && existsSync(out));
        });
    });
}

export class ScreenRecording {
    private readonly parts: string[] = [];
    private timer: NodeJS.Timeout | undefined;
    private rolling: Promise<void> = Promise.resolve();
    /** When its first part began (epoch ms): a moment of the game is found in the video by it. */
    private startedAt: number | undefined;
    private readonly stamp: string = new Date().toISOString().replace(/[:.]/g, "-");

    constructor(
        private readonly adb: Adb,
        private readonly dir: string,
        private readonly size: { width: number; height: number }
    ) {}

    private partFile(n: number): string {
        return join(this.dir, `android-${this.stamp}-part${n}.webm`);
    }

    async start(): Promise<void> {
        await this.startPart();
        this.timer = setInterval((): void => {
            this.rolling = this.rolling.then(async (): Promise<void> => {
                await this.adb.screenRecord(undefined).catch((): void => undefined);
                await this.startPart().catch((): void => undefined);
            });
        }, PART_MS);
        this.timer.unref();
    }

    private async startPart(): Promise<void> {
        const file: string = this.partFile(this.parts.length + 1);
        // Half the display: a video to watch, not to read pixels from.
        const size: string = `${Math.round(this.size.width / 2 / 2) * 2}x${Math.round(this.size.height / 2 / 2) * 2}`;
        // 12 fps: the emulator encodes VP9 on the CPU, and at 24 a busy machine played Hopper 5× slower while it recorded.
        await this.adb.screenRecord(file, { size, fps: 12 });
        this.startedAt ??= Date.now();
        this.parts.push(file);
    }

    /** Stops it; the video (one file when the parts could be joined) and its parts. */
    async stop(): Promise<{ filePath?: string; parts?: string[]; startedAt?: number }> {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
        await this.rolling;
        await this.adb.screenRecord(undefined).catch((): void => undefined);
        const parts: string[] = [];
        for (const part of this.parts) {
            if (await settled(part)) {
                parts.push(part);
            }
        }
        if (parts.length === 0) {
            return {};
        }
        if (parts.length === 1) {
            return { filePath: parts[0], parts, startedAt: this.startedAt };
        }
        const joined: string = join(this.dir, `android-${this.stamp}.webm`);
        return { filePath: (await joinParts(parts, joined)) ? joined : parts[0], parts, startedAt: this.startedAt };
    }
}
