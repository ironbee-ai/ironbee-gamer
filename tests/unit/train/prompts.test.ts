import { Perception } from "../../../src/game/types";
import { scoreRule } from "../../../src/train/prompts";
import { fakeGameDefinition } from "../../helpers/fake-game";

describe("scoreRule", (): void => {
    it("keeps a score expression out of the trainer's sight", (): void => {
        expect(scoreRule(fakeGameDefinition())).toBe("SCORE: tenths (measured from the game's own state; you never see that reading as a state field).");
    });

    it("tells the trainer a score from the state is its extractor's own score and over, an Android game's always", (): void => {
        const rule: string = scoreRule(
            fakeGameDefinition({ url: "android-app://ai.ironbee.hopper", perception: { adapter: Perception.PIXELS }, score: { fromState: true, label: "blocks passed" } })
        );
        expect(rule).toContain("measured from YOUR state");
        expect(rule).toContain("`score` (a number: blocks passed");
        expect(rule).toContain("`over` (true once the game has ended");
        expect(rule).not.toContain("you never see");
    });
});
