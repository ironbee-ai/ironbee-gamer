import { GameAction } from "../../../src/game/types";
import { lookOf } from "../../../src/play/look";

describe("an action's turn", (): void => {
    const turn = (look: GameAction["look"]): GameAction => ({ id: "TURN", description: "turns", look });

    it("is its own number, or what the state's field says, in whole pixels and no further than a decision goes", (): void => {
        expect(lookOf(turn({ x: -40 }), {})).toEqual({ x: -40, y: 0 });
        expect(lookOf(turn({ x: "toEnemyX", y: "toEnemyY" }), { toEnemyX: 12.6, toEnemyY: -9_000 })).toEqual({ x: 13, y: -2_000 });
    });

    it("is none where the state does not say: no enemy, a word, nothing to turn by", (): void => {
        expect(lookOf(turn({ x: "toEnemyX" }), { toEnemyX: null })).toBeUndefined();
        expect(lookOf(turn({ x: "toEnemyX" }), { toEnemyX: "left" })).toBeUndefined();
        expect(lookOf(turn({ x: "toEnemyX" }), undefined)).toBeUndefined();
        expect(lookOf(turn({ x: 0, y: 0 }), {})).toBeUndefined();
        expect(lookOf({ id: "W", description: "walks", keys: ["KeyW"] }, {})).toBeUndefined();
    });
});
