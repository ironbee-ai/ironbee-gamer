/** A fault's video: which seconds are shown, and the recording's frames put back on the game's clock. */

import { clipWindow, cutClip, framesOf, isChoppy, Mark, speedOver, wallAt } from "../../../src/edge/clip";
import { EdgeClip } from "../../../src/edge/types";

import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";

/** The game at half the clock's speed, standing still from 2 s to 4 s of it (pictures taken). */
const MARKS: Mark[] = [
    { wallMs: 0, gameMs: 0 },
    { wallMs: 2_000, gameMs: 1_000 },
    { wallMs: 4_000, gameMs: 1_001 },
    { wallMs: 22_000, gameMs: 10_000 },
];

describe("a fault's video", () => {
    it("shows some seconds before the moment and a few after, 5 at least, within what was played", () => {
        expect(clipWindow(20_000, 60_000)).toEqual({ fromMs: 15_000, toMs: 23_000 });
        expect(clipWindow(0, 60_000)).toEqual({ fromMs: 0, toMs: 5_000 });
        expect(clipWindow(59_000, 60_000)).toEqual({ fromMs: 54_000, toMs: 60_000 });
        expect(clipWindow(60_000, 60_000)).toEqual({ fromMs: 55_000, toMs: 60_000 });
        expect(clipWindow(2_000, 3_000)).toEqual({ fromMs: 0, toMs: 3_000 });
    });

    it("finds the recording's moment between the marks around it", () => {
        expect(wallAt(MARKS, 500)).toBe(1_000);
        expect(wallAt(MARKS, 10_000)).toBe(22_000);
        expect(wallAt(MARKS, 99_000)).toBe(22_000);
        expect(wallAt(MARKS, 0)).toBe(0);
    });

    it("skips what was recorded while the game stood still, and gives every moment its game time", () => {
        const frames: number[] = framesOf(MARKS, 0, 2_000, 0);
        // 60 a second, whatever the recorder's own.
        expect(frames).toHaveLength(120);
        // Frames 50 to 100 are the two seconds it stood still.
        expect(frames.filter((f: number): boolean => f > 52 && f < 98)).toEqual([]);
        expect(frames).toEqual([...frames].sort((x: number, y: number): number => x - y));
    });

    it("has more frames of what was played slowly, and never goes back", () => {
        const slow: Mark[] = [{ wallMs: 0, gameMs: 0 }, { wallMs: 1_000, gameMs: 1_000 }, { wallMs: 5_000, gameMs: 2_000 }];
        const distinct: (from: number, to: number) => number = (from: number, to: number): number => new Set(framesOf(slow, from, to, 0)).size;
        expect(distinct(0, 1_000)).toBeLessThanOrEqual(26);
        expect(distinct(1_000, 2_000)).toBe(60);
    });

    it("tells a try that ran too fast for its recording", () => {
        const fast: Mark[] = [{ wallMs: 0, gameMs: 0 }, { wallMs: 3_000, gameMs: 9_000 }];
        expect(speedOver(fast, 0, 9_000)).toBe(3);
        expect(isChoppy({ file: "", marks: fast }, 0, 9_000)).toBe(true);
        expect(isChoppy({ file: "", marks: MARKS }, 0, 9_000)).toBe(false);
    });

    it("keeps the whole recording, the part to show named, where there is no ffmpeg; nothing without a recording", async () => {
        const dir: string = mkdtempSync(path.join(tmpdir(), "ibgamer-clip-test-"));
        try {
            const file: string = path.join(dir, "whole.webm");
            expect(await cutClip({ file, marks: MARKS }, 6_000, "fault-1", dir, "no-such-ffmpeg")).toBeUndefined();
            writeFileSync(file, "webm");
            const clip: EdgeClip | undefined = await cutClip({ file, marks: MARKS }, 6_000, "fault-1", dir, "no-such-ffmpeg");
            expect(clip).toMatchObject({ file: "whole.webm", seconds: 8, momentAt: 5 });
            expect(clip?.part?.from).toBeCloseTo(2, 1);
            expect(existsSync(path.join(dir, "fault-1.mp4"))).toBe(false);
            expect(readdirSync(dir)).toEqual(["whole.webm"]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
