import { ProbeResult, StepResult } from "../../../src/devtools/protocol";
import { GameDefinition } from "../../../src/game/types";
import { GoalWriter } from "../../../src/reader/goal-writer";
import { FakeGame, fakeGameDefinition } from "../../helpers/fake-game";

import { existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";

/** A page whose title says the keys, with one script. */
class Page extends FakeGame {
    private shot: number = 0;

    async step(r: Parameters<FakeGame["step"]>[0]): Promise<StepResult> {
        const result: StepResult = await super.step(r);
        return { ...result, raw: { text: this.steps.length < 2 ? "Press Space to jump" : "Score 0" } };
    }

    async probe(): Promise<ProbeResult> {
        return { scripts: ["https://93.184.216.34/game.js"], inlineScripts: [], engines: [], canvases: [], suggested: "canvas2d" } as unknown as ProbeResult;
    }

    async screenshot(): Promise<string> {
        return `goal-try-${++this.shot}.png`;
    }
}

describe("GoalWriter", (): void => {
    let workDir: string;
    const game: GameDefinition = { ...fakeGameDefinition(), url: "https://93.184.216.34/", goal: "" };

    beforeEach((): void => {
        workDir = mkdtempSync(path.join(tmpdir(), "ibgamer-goal-"));
    });

    afterEach((): void => {
        rmSync(workDir, { recursive: true, force: true });
    });

    async function write(replies: string[], of: GameDefinition = game): Promise<{ goal: string; prompts: string[]; page: Page }> {
        const page: Page = new Page();
        const prompts: string[] = [];
        const goal: string = await new GoalWriter({
            openBrowser: (): Page => page,
            ask: async (prompt: string): Promise<string> => {
                prompts.push(prompt);
                return replies[prompts.length - 1];
            },
            fetchText: async (): Promise<string> => "addEventListener('keydown', jump)",
        }).write({ game: of, workDir });
        return { goal, prompts, page };
    }

    it("tries the inputs and shows the trainer the screens, the page's text and its code", async (): Promise<void> => {
        const { goal, prompts, page } = await write(['{"goal": "Space  jumps.\\nA hit ends it."}']);
        expect(goal).toBe("Space jumps. A hit ends it.");
        expect(prompts[0]).toContain("Press Space to jump");
        expect(prompts[0]).toContain("ArrowLeft held: ./goal-try-3.png");
        expect(prompts[0]).toMatch(/\.\/scripts\/\S*game/);
        expect(existsSync(path.join(workDir, "scripts"))).toBe(true);
        expect(page.steps.some((s): boolean => s.hold?.includes("Space") === true)).toBe(true);
        expect(page.closed).toBe(true);
    });

    it("asks once more when the reply holds no goal, then gives up", async (): Promise<void> => {
        const { goal, prompts } = await write(["I cannot", '{"goal": "Arrows steer."}']);
        expect(goal).toBe("Arrows steer.");
        expect(prompts[1]).toContain("YOUR LAST REPLY COULD NOT BE USED");
        await expect(write(['{"goal": ""}', "{}"])).rejects.toThrow(/could not say how the game is played/);
    });

    it("taps and swipes in an Android game, which has no page to probe", async (): Promise<void> => {
        const { prompts, page } = await write(['{"goal": "Tap to stack."}'], { ...game, url: "android-app://com.example.stack" });
        expect(prompts[0]).toContain("a swipe up");
        expect(prompts[0]).not.toContain("./scripts");
        expect(page.steps.some((s): boolean => s.hold !== undefined && s.hold.length > 0)).toBe(false);
    });
});
