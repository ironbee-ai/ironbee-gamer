import { existsSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { onGameClock, showings } from "../../../src/play/film";

const total: (shown: number[]) => number = (shown: number[]): number => shown.reduce((a: number, b: number): number => a + b, 0);

describe("a recording on the game's clock", (): void => {
    it("shows each picture as long as the game did when it ran at its own speed", (): void => {
        const shown: number[] = showings([{ wallMs: 0, gameMs: 0 }, { wallMs: 1_000, gameMs: 1_000 }]);
        // A second of play and one of the end, 50 pictures each, from a recorder of 25 a second.
        expect(total(shown)).toBe(100);
        expect(shown.slice(1, 24).every((n: number): boolean => n === 2)).toBe(true);
    });

    it("leaves out the pictures of a pause, however long it was", (): void => {
        const played: number[] = showings([{ wallMs: 0, gameMs: 0 }, { wallMs: 400, gameMs: 400 }, { wallMs: 5_400, gameMs: 400 }, { wallMs: 5_800, gameMs: 800 }]);
        expect(total(played)).toBe(90);
        expect(total(played.slice(11, 134))).toBe(0);
    });

    it("begins where the play does, not where the recording did", (): void => {
        const shown: number[] = showings([{ wallMs: 2_000, gameMs: 0 }, { wallMs: 2_400, gameMs: 400 }]);
        expect(total(shown.slice(0, 50))).toBe(0);
        expect(shown[50]).toBeGreaterThan(0);
    });

    it("has nothing to go by without two marks", (): void => {
        expect(showings([{ wallMs: 0, gameMs: 0 }])).toEqual([]);
    });

    it("keeps the recording where it cannot be made: no ffmpeg", async (): Promise<void> => {
        const dir: string = mkdtempSync(path.join(tmpdir(), "ibgamer-film-"));
        const file: string = path.join(dir, "play.webm");
        writeFileSync(file, "a recording");
        const marks: Array<{ wallMs: number; gameMs: number }> = [{ wallMs: 0, gameMs: 0 }, { wallMs: 100, gameMs: 100 }];
        expect(await onGameClock(file, marks, path.join(dir, "no-such-ffmpeg"))).toBe(file);
        expect(existsSync(file)).toBe(true);
        rmSync(dir, { recursive: true, force: true });
    });
});
