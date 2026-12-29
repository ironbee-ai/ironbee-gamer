import { againOf, EdgePlan, Judgement, judgementOf, LookedAt, planOf, repairOf, spotOf, thinTicks } from "../../../src/edge/prompts";
import { EdgeArea, EdgeShot, EdgeTick, EdgeVerdict, FindingKind, Severity } from "../../../src/edge/types";

const SCRIPT: string = "function drive() { return null; }";
const SHOTS: EdgeShot[] = [{ file: "cases/a/shot-1.png", gameMs: 0, label: "play begins" }];

describe("planOf", () => {
    it("reads the cases, with ids fit for folders, times kept in range and those over the number asked for named only", () => {
        const plan: EdgePlan = planOf(
            JSON.stringify({
                understood: "A runner.",
                watch: "window.game.x;",
                cases: [
                    { id: "../Hit It", title: "Hits it", area: "limits", script: SCRIPT, seconds: 900, tickMs: 2, viewport: { width: 390, height: 844 } },
                    { id: "../Hit It", title: "Hits it again", area: "nonsense", script: SCRIPT, afterOver: true },
                    { title: "No script" },
                    null,
                    { id: "third", title: "One too many", script: SCRIPT },
                ],
                more: ["Another", 3],
            }),
            { cases: 2, maxSeconds: 60 }
        );
        expect(plan.watch).toBe("window.game.x");
        expect(plan.cases.map((c: { id: string }): string => c.id)).toEqual(["hit-it", "hit-it-2"]);
        expect(plan.cases[0]).toMatchObject({ area: EdgeArea.LIMITS, seconds: 60, tickMs: 16, afterSeconds: 3, viewport: { width: 390, height: 844 } });
        expect(plan.cases[1]).toMatchObject({ area: EdgeArea.RULES, afterOver: true });
        expect(plan.more).toEqual(["One too many", "Another"]);
    });

    it("refuses a plan with no case to try", () => {
        expect((): EdgePlan => planOf('{"cases": []}', { cases: 2, maxSeconds: 60 })).toThrow("the reply holds no edge case");
    });
});

describe("judgementOf", () => {
    it("is a bug exactly when there are findings, each with a picture that was taken", () => {
        const found: Judgement = judgementOf(
            JSON.stringify({ verdict: "ok", seen: "It sank.", findings: [{ kind: "visual", severity: "high", what: "The board is under the road", shot: "./cases/a/shot-1.png" }, { what: "The sky is black", shot: "made-up.png" }, { what: "" }] }),
            SHOTS
        );
        expect(found.verdict).toBe(EdgeVerdict.BUG);
        expect(found.findings).toEqual([
            { kind: FindingKind.VISUAL, severity: Severity.HIGH, what: "The board is under the road", expected: "", shot: "cases/a/shot-1.png" },
            { kind: FindingKind.BEHAVIOUR, severity: Severity.MEDIUM, what: "The sky is black", expected: "" },
        ]);
        expect(judgementOf('{"verdict": "bug", "seen": "?", "findings": []}', SHOTS).verdict).toBe(EdgeVerdict.UNCLEAR);
        expect(judgementOf('{"verdict": "impossible", "seen": "It never turns."}', SHOTS).verdict).toBe(EdgeVerdict.IMPOSSIBLE);
        expect(judgementOf('{"verdict": "great"}', SHOTS).verdict).toBe(EdgeVerdict.UNCLEAR);
    });
});

describe("the other replies", () => {
    it("reads scripts written again, and what was seen a second time", () => {
        expect(repairOf(JSON.stringify({ watch: "1", cases: [{ id: "a", script: SCRIPT, seconds: 500 }, { id: "b", impossible: "clamped" }, {}] }), 60)).toEqual({
            watch: "1",
            cases: new Map([
                ["a", { script: SCRIPT, seconds: 60 }],
                ["b", { impossible: "clamped" }],
            ]),
        });
        expect(againOf('{"again": [true, "no"]}', 3)).toEqual([true, undefined, undefined]);
    });

    it("thins a long try's readings, the moment it happened kept whole", () => {
        const ticks: EdgeTick[] = Array.from({ length: 500 }, (_: unknown, i: number): EdgeTick => ({ ms: i * 16 }));
        const thin: EdgeTick[] = thinTicks(ticks, 4_000);
        expect(thin.length).toBeLessThanOrEqual(45);
        expect(thin[0].ms).toBe(0);
        expect(thin[thin.length - 1].ms).toBe(499 * 16);
        for (let ms: number = 3_920; ms <= 4_080; ms += 16) {
            expect(thin.some((t: EdgeTick): boolean => t.ms === ms)).toBe(true);
        }
        expect(thinTicks(ticks.slice(0, 10), undefined)).toHaveLength(10);
    });
});

describe("spotOf", () => {
    const pictures: LookedAt[] = [{ file: "spot-a-1/picture-1.png", width: 1_000, height: 500, says: "play begins" }];
    const frames: LookedAt[] = [{ file: "spot-a-1/frame-01.png", width: 200, height: 100, says: "second 4.8" }, { file: "spot-a-1/frame-02.png", width: 200, height: 100, says: "second 5.0" }];

    it("gives the fault's place in parts of the picture and of the video's frame, kept inside it", () => {
        const spots: ReturnType<typeof spotOf> = spotOf('{"label": "Arm goes into the car.", "picture": "./spot-a-1/picture-1.png", "inPicture": [100, 50, 300, 250], "frame": "frame-02.png", "inFrame": [250, 80, 150, 20]}', pictures, frames);
        expect(spots.picture).toEqual({ index: 0, spot: { label: "Arm goes into the car", box: { x: 0.1, y: 0.1, width: 0.2, height: 0.4 } } });
        expect(spots.frame).toEqual({ index: 1, spot: { label: "Arm goes into the car", box: { x: 0.75, y: 0.2, width: 0.25, height: 0.6 } } });
    });

    it("has no box for what is no thing at a place, and nothing for a picture that was not shown", () => {
        const spots: ReturnType<typeof spotOf> = spotOf('{"label": "N does nothing", "picture": "spot-a-1/picture-1.png", "inPicture": null, "frame": "made-up.png", "inFrame": [1, 2, 3, 4]}', pictures, frames);
        expect(spots).toEqual({ picture: { index: 0, spot: { label: "N does nothing" } } });
        expect(spotOf('{"label": "x", "picture": "spot-a-1/picture-1.png", "inPicture": [5, 5, 5, 9]}', pictures, []).picture?.spot.box).toBeUndefined();
    });
});
