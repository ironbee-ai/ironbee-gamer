import { readKnobs, withKnobs } from "../../../src/train/knobs";

describe("the numbers named in a version's rules", () => {
    const SOURCE: string = 'function teach(state) { var KNOBS = { far: 12, "room": .8, lean: -0.35, // how far\n small: 1e-3 }; return state.x > KNOBS.far ? "go" : "wait: 3"; }';

    it("are read from the source", () => {
        expect(readKnobs(SOURCE)).toEqual({ far: 12, room: 0.8, lean: -0.35, small: 0.001 });
    });

    it("are written back in place, and nothing else changes", () => {
        const out: string = withKnobs(SOURCE, { far: 9.87654321, lean: -0.5, unknown: 7 });
        expect(readKnobs(out)).toEqual({ far: 9.877, room: 0.8, lean: -0.5, small: 0.001 });
        expect(out.replace("9.877", "12").replace("-0.5", "-0.35")).toBe(SOURCE);
    });

    it("are none where the rules name none", () => {
        expect(readKnobs("function teach(state) { return 'go'; }")).toEqual({});
        expect(withKnobs("function teach(state) { return 'go'; }", { far: 1 })).toBe("function teach(state) { return 'go'; }");
    });

    it("leaves what is no plain number alone", () => {
        expect(readKnobs("var KNOBS = { a: 1, b: 2 * Math.PI, c: x };")).toEqual({ a: 1 });
    });
});
