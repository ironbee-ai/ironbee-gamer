/**
 * A fault as a short video: the seconds around the moment it shows, cut from the recording of its try. The recording runs
 * on this machine's clock while the game's own stands still between steps (a picture taken, a script run), so its frames
 * are put back on the game's clock: what is watched moves as the game does. ffmpeg cuts it; without one the whole
 * recording is kept, and the player is told which part of it to show.
 */

import { execFile } from "child_process";
import { existsSync, linkSync, mkdtempSync, readdirSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { EdgeClip } from "./types";

/** Game time shown before the moment a fault shows, and after it. */
const BEFORE_MS: number = 5_000;
const AFTER_MS: number = 3_000;
/** The shortest a clip is, when the try is that long. */
const SHORTEST_MS: number = 5_000;
/** The recorder's frames a second, and a clip's: more, for the moment itself is played slower than the clock and has more to show. */
const FPS: number = 25;
const FRAME_MS: number = 1_000 / FPS;
const CLIP_FPS: number = 60;
const MAX_WIDTH: number = 1_280;
const FFMPEG_MS: number = 60_000;
/** Played faster than this beside the clock, a recording has too few frames for the game's own speed. */
const CHOPPY: number = 1.6;

/** Where the game's clock stood at a moment of the recording, both in ms from their start. */
export interface Mark {
    wallMs: number;
    gameMs: number;
}

/** A try's recording, and the game's clock beside it. */
export interface TryVideo {
    /** Its absolute path. */
    file: string;
    marks: Mark[];
}

/** The part of a try to show for what happened at `atMs`: some seconds before it and a few after, within what was played. */
export function clipWindow(atMs: number, endMs: number): { fromMs: number; toMs: number } {
    const from: number = Math.max(0, Math.min(atMs, endMs) - BEFORE_MS);
    const to: number = Math.min(endMs, Math.max(atMs + AFTER_MS, from + SHORTEST_MS));
    return { fromMs: Math.max(0, Math.min(from, to - SHORTEST_MS)), toMs: to };
}

/** The moment of the recording the game's clock came to `gameMs`, between the two marks around it. */
export function wallAt(marks: Mark[], gameMs: number): number {
    const next: number = marks.findIndex((m: Mark): boolean => m.gameMs >= gameMs);
    if (next === -1) {
        return marks[marks.length - 1]?.wallMs ?? 0;
    }
    if (next === 0) {
        return marks[0].wallMs;
    }
    const a: Mark = marks[next - 1];
    const b: Mark = marks[next];
    return a.wallMs + ((b.wallMs - a.wallMs) * (gameMs - a.gameMs)) / (b.gameMs - a.gameMs);
}

/** The recording's frame each frame of the clip shows, in order (`first`: the recording's moment frame 0 was taken from). */
export function framesOf(marks: Mark[], fromMs: number, toMs: number, first: number): number[] {
    const out: number[] = [];
    const count: number = Math.round(((toMs - fromMs) * CLIP_FPS) / 1_000);
    for (let i: number = 0; i < count; i++) {
        const frame: number = Math.max(0, Math.round((wallAt(marks, fromMs + (i * 1_000) / CLIP_FPS) - first) / FRAME_MS));
        out.push(Math.max(frame, out[i - 1] ?? 0));
    }
    return out;
}

/** How many times faster than the clock the game ran over this part. */
export function speedOver(marks: Mark[], fromMs: number, toMs: number): number {
    return (toMs - fromMs) / Math.max(1, wallAt(marks, toMs) - wallAt(marks, fromMs));
}

export function isChoppy(video: TryVideo, fromMs: number, toMs: number): boolean {
    return speedOver(video.marks, fromMs, toMs) > CHOPPY;
}

function run(command: string, args: string[]): Promise<boolean> {
    return new Promise<boolean>((resolve: (ok: boolean) => void): void => {
        execFile(command, args, { timeout: FFMPEG_MS }, (err: Error | null): void => resolve(!err));
    });
}

/**
 * The part of a try's recording around `atMs` (game ms), written as `<name>.mp4` beside it. `runDir`: the run's folder,
 * which the clip's path is kept relative to. Nothing when there is no such part, or no frame of it.
 */
export async function cutClip(video: TryVideo, atMs: number, name: string, runDir: string, ffmpeg: string = "ffmpeg"): Promise<EdgeClip | undefined> {
    const endMs: number = video.marks[video.marks.length - 1]?.gameMs ?? 0;
    const { fromMs, toMs } = clipWindow(atMs, endMs);
    if (toMs <= fromMs || !existsSync(video.file)) {
        return undefined;
    }
    const start: number = wallAt(video.marks, fromMs);
    const length: number = wallAt(video.marks, toMs) - start;
    const seconds: number = Math.round((toMs - fromMs) / 100) / 10;
    const momentAt: number = Math.max(0, Math.round((atMs - fromMs) / 100) / 10);
    const rel: (file: string) => string = (file: string): string => path.relative(runDir, file).split(path.sep).join("/");
    const out: string = path.join(path.dirname(video.file), `${name}.mp4`);
    const work: string = mkdtempSync(path.join(tmpdir(), "ibgamer-clip-"));
    try {
        const size: string = `scale='trunc(min(${MAX_WIDTH},iw)/2)*2':-2`;
        const read: string[] = ["-y", "-loglevel", "error", "-ss", (start / 1_000).toFixed(3), "-t", ((length + 2 * FRAME_MS) / 1_000).toFixed(3), "-i", video.file];
        if (await run(ffmpeg, [...read, "-vf", `fps=${FPS},${size}`, "-q:v", "3", path.join(work, "f%06d.jpg")])) {
            const have: number = readdirSync(work).length;
            const frames: number[] = framesOf(video.marks, fromMs, toMs, start);
            if (have > 0 && frames.length > 0) {
                frames.forEach((frame: number, i: number): void => linkSync(path.join(work, `f${String(Math.min(have, frame + 1)).padStart(6, "0")}.jpg`), path.join(work, `s${String(i + 1).padStart(6, "0")}.jpg`)));
                const join: string[] = ["-y", "-loglevel", "error", "-framerate", String(CLIP_FPS), "-i", path.join(work, "s%06d.jpg")];
                if ((await run(ffmpeg, [...join, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out])) && existsSync(out) && statSync(out).size > 0) {
                    return { file: rel(out), seconds, momentAt };
                }
            }
        }
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
    rmSync(out, { force: true });
    // No ffmpeg: the recording itself, the part to show and how fast named.
    return { file: rel(video.file), seconds, momentAt, part: { from: start / 1_000, to: (start + length) / 1_000 } };
}

/** Pictures no wider than this are looked at whole: a larger one is made smaller on the way, and a place in it with it. */
const LOOKED_AT_WIDTH: number = 1_280;

/** A copy of a picture, or of the frame `second` into a video, as a PNG to look at; whether it was made. */
export async function stillOf(source: string, out: string, second?: number, ffmpeg: string = "ffmpeg"): Promise<boolean> {
    rmSync(out, { force: true });
    const at: string[] = second === undefined ? [] : ["-ss", Math.max(0, second).toFixed(3)];
    return (await run(ffmpeg, ["-y", "-loglevel", "error", ...at, "-i", source, "-frames:v", "1", "-vf", `scale='min(${LOOKED_AT_WIDTH},iw)':-1`, out])) && existsSync(out);
}
