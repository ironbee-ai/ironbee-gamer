import { actionInput, Drive, DriveInput, DriveScript, MAX_KEYS, otherInput, readDrive } from "../../../src/edge/drive";
import { ScriptError } from "../../../src/play/sandbox";

const INPUT: DriveInput = { ms: 0, raw: { x: 1 }, watch: null, state: null, score: null, rules: { action: "NOOP", keys: [] }, happenedAt: null };

describe("readDrive", () => {
    it("leaves the tick to the rules when the script gives nothing, or only a press, a note or a picture", () => {
        expect(readDrive(null)).toEqual({ rules: true, input: {}, done: false });
        expect(readDrive({ press: ["KeyR"], note: "now", shot: "restart" })).toEqual({ rules: true, input: { press: ["KeyR"] }, note: "now", shot: "restart", done: false });
        expect(readDrive({ happened: true }).happened).toBe("it happened");
    });

    it("takes the tick from the rules when the script holds, clicks or points", () => {
        expect(readDrive({ hold: [] }).rules).toBe(false);
        expect(readDrive({ click: { x: 0.2, y: 1 } })).toMatchObject({ rules: false, input: { click: { x: 0.2, y: 1 } } });
        expect(readDrive({ pointer: false })).toMatchObject({ rules: false, input: { pointer: false } });
        expect(readDrive({ hold: ["ArrowLeft", "ArrowRight", "ArrowLeft"] }).input.hold).toEqual(["ArrowLeft", "ArrowRight"]);
    });

    it("refuses what is no player's input", () => {
        for (const bad of ["left", [1], { hold: ["Meta+W"] }, { press: [7] }, { hold: Array.from({ length: MAX_KEYS + 1 }, (_: unknown, i: number): string => `Key${i}`) }, { click: { x: 2, y: 0 } }, { swipe: { from: { x: 0, y: 0 } } }]) {
            expect((): Drive => readDrive(bad)).toThrow(ScriptError);
        }
    });
});

describe("DriveScript", () => {
    it("keeps a memory between ticks, and reaches nothing of this process", () => {
        const script: DriveScript = new DriveScript("function drive(input, memory) { memory.n = (memory.n || 0) + 1; return { hold: memory.n > 1 ? ['Space'] : [], note: typeof process + typeof require }; }", 1);
        expect(script.drive(INPUT)).toMatchObject({ input: { hold: [] }, note: "undefinedundefined" });
        expect(script.drive(INPUT).input.hold).toEqual(["Space"]);
    });
});

describe("a tick's input", () => {
    it("is the action's keys, its click only when it was just chosen", () => {
        expect(actionInput({ id: "FLAP", description: "", click: true }, true)).toEqual({ hold: [], click: true });
        expect(actionInput({ id: "FLAP", description: "", click: true }, false)).toEqual({ hold: [] });
        expect(actionInput(undefined, true)).toEqual({ hold: [] });
    });

    it("is said in words beside the keys held", () => {
        expect(otherInput({ hold: ["Space"] })).toBeUndefined();
        expect(otherInput({ press: ["KeyR"], click: true })).toBe("press KeyR, click the centre");
    });
});
