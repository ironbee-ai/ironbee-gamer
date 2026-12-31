/**
 * A play's recording, put back on the game's clock. The recorder runs on this machine's clock, while the game's own stands
 * still for a decision, a heavy frame or a page loading again: as recorded, all of those are pauses in the video (120 s of
 * a 3D game filmed as 264 s). Each frame of the kept video shows what the game showed at that moment of its own time.
 * Without ffmpeg the recording is kept as it is.
 */

import { ChildProcess, spawn } from "child_process";
import { existsSync, rmSync, statSync } from "fs";
import path from "path";
import { Mark } from "../edge/clip";

/** The recorder's frames a second. */
const FPS: number = 25;
/** The kept video's: twice the recorder's, for a game that ran slower than its own speed has more frames than those. */
const FILM_FPS: number = 50;
/** What is kept after the last step: the end screen, long enough to be seen. */
const END_MS: number = 1_000;
/** Beside the recording's length, how long the work may take: past it the recording is kept as it is. */
const SPARE_MS: number = 60_000;

/** How many times each frame of the recording is shown in the video, in order (0: left out). `marks` in order of both clocks. */
export function showings(marks: Mark[]): number[] {
    const out: number[] = [];
    if (marks.length < 2) {
        return out;
    }
    const last: Mark = marks[marks.length - 1];
    const all: Mark[] = [...marks, { wallMs: last.wallMs + END_MS, gameMs: last.gameMs + END_MS }];
    const from: number = all[0].gameMs;
    const count: number = Math.round(((last.gameMs + END_MS - from) * FILM_FPS) / 1_000);
    let next: number = 1;
    for (let i: number = 0; i < count; i++) {
        const gameMs: number = from + (i * 1_000) / FILM_FPS;
        while (next < all.length - 1 && all[next].gameMs < gameMs) {
            next++;
        }
        const a: Mark = all[next - 1];
        const b: Mark = all[next];
        const part: number = b.gameMs > a.gameMs ? Math.min(1, (gameMs - a.gameMs) / (b.gameMs - a.gameMs)) : 1;
        const frame: number = Math.max(0, Math.floor(((a.wallMs + (b.wallMs - a.wallMs) * part) * FPS) / 1_000));
        while (out.length <= frame) {
            out.push(0);
        }
        out[frame]++;
    }
    return out;
}

/** Writes to a stream that may be full, waiting until it takes more. */
async function write(to: NodeJS.WritableStream, data: Buffer): Promise<void> {
    if (!to.write(data)) {
        await new Promise<void>((resolve: () => void): void => {
            const go: () => void = (): void => {
                to.off("drain", go);
                to.off("close", go);
                resolve();
            };
            to.once("drain", go);
            to.once("close", go);
        });
    }
}

/** Whether a program ended well; one that could not be started did not. */
function ended(child: ChildProcess): Promise<boolean> {
    return new Promise<boolean>((resolve: (ok: boolean) => void): void => {
        child.once("error", (): void => resolve(false));
        child.once("close", (code: number | null): void => resolve(code === 0));
    });
}

/** The recording's pictures from one ffmpeg to another, each as many times as it is shown; the last one again for what is past the end. */
async function passFrames(from: NodeJS.ReadableStream, to: NodeJS.WritableStream, shown: number[]): Promise<void> {
    let held: Buffer = Buffer.alloc(0);
    /** What came since, joined to it only once there is a whole picture. */
    let come: Buffer[] = [];
    let waiting: number = 0;
    let size: number = 0;
    let index: number = 0;
    let frame: Buffer | undefined;
    for await (const chunk of from) {
        come.push(chunk as Buffer);
        waiting += (chunk as Buffer).length;
        if (size > 0 && held.length + waiting < size) {
            continue;
        }
        held = Buffer.concat([held, ...come]);
        come = [];
        waiting = 0;
        if (size === 0) {
            const line: number = held.indexOf("\n");
            if (line === -1) {
                continue;
            }
            const header: string = held.subarray(0, line).toString("latin1");
            const width: number = Number(/ W(\d+)/.exec(header)?.[1]);
            const height: number = Number(/ H(\d+)/.exec(header)?.[1]);
            // Each picture: the line "FRAME", then its 4:2:0 planes.
            size = "FRAME\n".length + (width * height * 3) / 2;
            await write(to, Buffer.from(`${header.replace(/ F\d+:\d+/, ` F${FILM_FPS}:1`)}\n`, "latin1"));
            held = held.subarray(line + 1);
        }
        while (held.length >= size) {
            frame = held.subarray(0, size);
            held = held.subarray(size);
            for (let i: number = 0; i < (shown[index] ?? 0); i++) {
                await write(to, frame);
            }
            index++;
        }
    }
    const left: number = shown.slice(index).reduce((a: number, b: number): number => a + b, 0);
    for (let i: number = 0; frame && i < left; i++) {
        await write(to, frame);
    }
}

/**
 * The recording on the game's clock, as an .mp4 beside it, which takes its place; the recording itself when that cannot be
 * made. `marks`: where the game's clock stood, on the recording's own.
 */
export async function onGameClock(file: string, marks: Mark[], ffmpeg: string = "ffmpeg"): Promise<string> {
    const shown: number[] = showings(marks);
    if (shown.length === 0 || !existsSync(file)) {
        return file;
    }
    const out: string = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}.mp4`);
    const quiet: string[] = ["-y", "-loglevel", "error"];
    const even: string = "scale=trunc(iw/2)*2:trunc(ih/2)*2";
    const reader: ChildProcess = spawn(ffmpeg, [...quiet, "-i", file, "-an", "-vf", `fps=${FPS},${even}`, "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", "-"], { stdio: ["ignore", "pipe", "ignore"] });
    const writer: ChildProcess = spawn(ffmpeg, [...quiet, "-f", "yuv4mpegpipe", "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out], { stdio: ["pipe", "ignore", "ignore"] });
    const both: Promise<boolean[]> = Promise.all([ended(reader), ended(writer)]);
    const stop: () => void = (): void => {
        reader.kill("SIGKILL");
        writer.kill("SIGKILL");
    };
    const timer: NodeJS.Timeout = setTimeout(stop, marks[marks.length - 1].wallMs + SPARE_MS);
    writer.stdin!.on("error", stop);
    try {
        await passFrames(reader.stdout!, writer.stdin!, shown).catch(stop);
        writer.stdin!.end();
        if ((await both).every(Boolean) && existsSync(out) && statSync(out).size > 0) {
            rmSync(file, { force: true });
            return out;
        }
    } finally {
        clearTimeout(timer);
    }
    rmSync(out, { force: true });
    return file;
}
