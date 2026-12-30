import { Pace, Player, PlayResult } from "../../../src/play/player";
import { leadingUp, SETBACK_GAP_MS, SetbackWatch } from "../../../src/play/setbacks";
import { FakeEngine } from "../../helpers/fake-engine";
import { fakeGameDefinition, fakeProfile, StumblingFakeGame } from "../../helpers/fake-game";

/** Which of these values, a frame every 2 s, began a setback. */
function begun(expression: string, states: unknown[], everyMs: number = 2_000): number[] {
    const watch: SetbackWatch = new SetbackWatch(expression);
    return states.flatMap((s: unknown, i: number): number[] => (watch.began(s, null, i * everyMs) ? [i] : []));
}

describe("SetbackWatch", (): void => {
    it("sees one where the expression turns true, not while it stays so nor on the first frame", (): void => {
        expect(begun("state.down", [true, false, true, true, false, true].map((down: boolean): unknown => ({ down })))).toEqual([2, 5]);
    });

    it("sees one where a number goes up, and follows it down", (): void => {
        expect(begun("state.falls", [3, 3, 4, 4, 0, 1].map((falls: number): unknown => ({ falls })))).toEqual([2, 5]);
        expect(begun("-state.lives", [3, 2, 2, 1, 3].map((lives: number): unknown => ({ lives })))).toEqual([1, 3]);
    });

    it("takes those close together for one", (): void => {
        const falls: unknown[] = [0, 1, 2, 3, 4].map((n: number): unknown => ({ falls: n }));
        expect(begun("state.falls", falls, SETBACK_GAP_MS / 2)).toEqual([1, 3]);
    });

    it("finds none on a frame it fails on, and says why once", (): void => {
        const watch: SetbackWatch = new SetbackWatch("raw.me.down");
        expect(watch.began({}, { me: { down: false } }, 0)).toBe(false);
        expect(watch.began({}, {}, 2_000)).toBe(false);
        expect(watch.error).toMatch(/undefined/);
        expect(watch.began({}, { me: { down: true } }, 4_000)).toBe(true);
    });

    it("picks the decisions that led to a moment, closer together towards it", (): void => {
        const ticks: Array<{ gameMs: number }> = Array.from({ length: 101 }, (_: unknown, i: number): { gameMs: number } => ({ gameMs: i * 100 }));
        expect(leadingUp(ticks, 10_000).map((t: { gameMs: number }): number => t.gameMs)).toEqual([6_000, 7_000, 8_000, 8_500, 9_000, 9_400, 9_700, 9_900, 10_000]);
        expect(leadingUp(ticks.slice(0, 2), 100).map((t: { gameMs: number }): number => t.gameMs)).toEqual([0, 100]);
        expect(leadingUp([], 100)).toEqual([]);
    });
});

describe("Player collecting setbacks", (): void => {
    const play: (collect: boolean) => Promise<PlayResult> = (collect: boolean): Promise<PlayResult> =>
        new Player(new StumblingFakeGame(), new FakeEngine((): string => "NOOP")).play({
            game: fakeGameDefinition(),
            profile: fakeProfile({ tickMs: 32, setbackWhen: "raw[raw.length - 1].n" }),
            episodes: 1,
            gameSeconds: 20,
            pace: Pace.TURN,
            ...(collect ? { collect: { windowFrames: 12 } } : {}),
        });

    it("counts them all and keeps the first ones with the frames and decisions before them", async (): Promise<void> => {
        const { setbacks, over } = (await play(true)).episodes[0];
        expect(over).toBe(false);
        expect(setbacks!.count).toBeGreaterThan(3);
        expect(setbacks!.moments).toHaveLength(3);
        const first: NonNullable<typeof setbacks>["moments"][number] = setbacks!.moments[0];
        expect(first.window).toHaveLength(12);
        expect((first.window[11] as Array<{ n?: number }>).at(-1)!.n).toBe(1);
        expect((first.window[10] as Array<{ n?: number }>).at(-1)!.n).toBe(0);
        expect(first.before.at(-1)!.choice).toBe("NOOP");
    });

    it("watches for nothing outside training", async (): Promise<void> => {
        expect((await play(false)).episodes[0].setbacks).toBeUndefined();
    });
});
