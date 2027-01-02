import { GameBrowser, RecordingStopped } from "../../../src/devtools/client";
import { OpenRequest, OpenResult, ProbeResult, SpriteCropsResult, StepRequest, StepResult } from "../../../src/devtools/protocol";
import { GameDefinition, InputStep, Perception } from "../../../src/game/types";
import { describeStep, FoundStart, lookExpression, StartFinder, verdictOf } from "../../../src/reader/start-finder";
import { withStart } from "../../../src/train/ready";
import { fakeGameDefinition } from "../../helpers/fake-game";

import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";

/**
 * A game with a way in: a title waiting for Enter, a menu whose "New game" is a page button, a name to type, then play.
 * `slowLoad`: after the name the game loads for 3 s of real time, which a fresh load run back to back does not wait for.
 */
class MenuGame implements GameBrowser {
    static opened: OpenRequest[] = [];
    screen: string = "title";
    name: string = "";
    waitedMs: number = 0;
    loadingSince: number | undefined;

    constructor(private readonly slowLoad: boolean = false) {}

    async open(request: OpenRequest): Promise<OpenResult> {
        MenuGame.opened.push(request);
        this.screen = "title";
        return { url: request.url, title: "menu game" };
    }

    async step(r: StepRequest): Promise<StepResult> {
        if (this.screen === "title" && r.press?.includes("Enter")) {
            this.screen = "menu";
        } else if (this.screen === "menu" && r.clickOn === "#new") {
            this.screen = "name";
        } else if (this.screen === "menu" && r.clickOn) {
            throw new Error(`nothing to click: ${r.clickOn} is not shown on the page`);
        } else if (this.screen === "name" && r.type) {
            this.name = r.type;
            this.screen = this.slowLoad ? "loading" : "playing";
            this.waitedMs = 0;
        }
        if (this.screen === "loading") {
            this.waitedMs += r.waitMs ?? 0;
            if (this.waitedMs >= 3_000) {
                this.screen = "playing";
            }
        }
        return r.observe === false ? {} : { raw: { text: this.screen, clickables: this.screen === "menu" ? [{ selector: "#new", text: "New game", tag: "button" }] : [] }, score: { over: false, score: 0 } };
    }

    async probe(): Promise<ProbeResult> {
        throw new Error("not used");
    }

    async spriteCrops(): Promise<SpriteCropsResult> {
        return { crops: {} };
    }

    async screenshot(dir: string, name: string): Promise<string> {
        return path.join(dir, `${name}-${this.screen}.png`);
    }

    async startRecording(): Promise<void> {}

    async stopRecording(): Promise<RecordingStopped> {
        return {};
    }

    async close(): Promise<void> {}
}

/** The trainer: reads the screen from the screenshot's name (the fake's) and answers as a player would. */
function trainer(replies: { wrongOnce?: boolean } = {}): { ask: (prompt: string) => Promise<string>; prompts: string[] } {
    const prompts: string[] = [];
    let wrong: boolean = replies.wrongOnce === true;
    return {
        prompts,
        ask: async (prompt: string): Promise<string> => {
            prompts.push(prompt);
            const shot: string = /Read (?:the screenshot )?\.\/(\S+)/.exec(prompt.split("NOW")[1] ?? prompt)?.[1] ?? "";
            const verify: boolean = prompt.includes("They were run again on a fresh load");
            const screen: string = (verify ? /Read \.\/(\S+): what that run reached/.exec(prompt)?.[1] ?? "" : shot).replace(/\.png$/, "").split("-").pop() as string;
            if (screen === "playing") {
                return JSON.stringify({ screen: "the level, the player in control", playing: true, step: null, why: "it moves" });
            }
            if (verify) {
                return JSON.stringify({ screen, playing: false, why: `stopped on the ${screen}` });
            }
            if (screen === "title") {
                return JSON.stringify({ screen: "title", playing: false, step: { press: ["Enter"] }, why: "press start" });
            }
            if (screen === "menu") {
                return JSON.stringify({ screen: "main menu", playing: false, step: { clickOn: "#new" }, why: "new game" });
            }
            if (screen === "name") {
                if (wrong) {
                    wrong = false;
                    return JSON.stringify({ screen: "name entry", playing: false, step: { type: "Oyuncu ğ" }, why: "a name" });
                }
                return JSON.stringify({ screen: "name entry", playing: false, step: { type: "Player", advanceMs: 500 }, why: "a name" });
            }
            return JSON.stringify({ screen: "loading", playing: false, step: { waitMs: 3000, advanceMs: 3000 }, why: "it loads" });
        },
    };
}

describe("StartFinder", (): void => {
    let workDir: string;
    beforeEach((): void => {
        workDir = mkdtempSync(path.join(tmpdir(), "start-finder-"));
        MenuGame.opened = [];
    });
    afterEach((): void => rmSync(workDir, { recursive: true, force: true }));

    const find = (game: GameDefinition, browsers: () => GameBrowser, t: ReturnType<typeof trainer>, log: string[] = []): Promise<FoundStart> =>
        new StartFinder({ openBrowser: browsers, ask: t.ask }).find({ game, workDir, onLog: (l: string): void => void log.push(l) });

    it("goes through a title, a menu's page button and a name, then checks the steps on a fresh load of another seed", async (): Promise<void> => {
        const t: ReturnType<typeof trainer> = trainer();
        const log: string[] = [];
        const found: FoundStart = await find(fakeGameDefinition({ start: [{ waitMs: 500, advanceMs: 500 }] }), (): GameBrowser => new MenuGame(), t, log);
        expect(found.start).toEqual([{ waitMs: 500, advanceMs: 500 }, { press: ["Enter"], advanceMs: 1000 }, { clickOn: "#new", advanceMs: 1000 }, { type: "Player", advanceMs: 500 }]);
        expect(found.added).toBe(3);
        expect(found.verifiedOn).toEqual([1001]);
        // Opened as the game is played, with the look read instead of the game's own read, on a training seed then an unseen one.
        expect(MenuGame.opened.map((o: OpenRequest): number | undefined => o.seed)).toEqual([101, 1001]);
        expect(MenuGame.opened[0].read).toContain("clickables");
        // The trainer is shown the selectors a click can aim at, and the steps so far.
        expect(t.prompts[1]).toContain('"selector":"#new"');
        expect(t.prompts[2]).toContain("click #new");
        expect(log.some((l: string): boolean => l.includes("checked on a fresh load (seed 1001)"))).toBe(true);
    });

    it("keeps a start that already reaches play as it is", async (): Promise<void> => {
        const start: InputStep[] = [{ press: ["Enter"], advanceMs: 500 }, { clickOn: "#new", advanceMs: 500 }, { type: "Me", advanceMs: 500 }];
        const found: FoundStart = await find(fakeGameDefinition({ start }), (): GameBrowser => new MenuGame(), trainer());
        expect(found).toMatchObject({ start, added: 0, verifiedOn: [1001] });
    });

    it("goes on from where a fresh load stops when the steps reached play only with the trainer's pauses, then checks the next seed", async (): Promise<void> => {
        // The first fresh load loads for longer than the finder's page did: the trainer's one wait is not enough there.
        let fresh: number = 0;
        const browsers = (): GameBrowser => {
            const g: MenuGame = new MenuGame(true);
            if (fresh++ === 1) {
                const step: (r: StepRequest) => Promise<StepResult> = g.step.bind(g);
                let needs: number = 6_000;
                g.step = async (r: StepRequest): Promise<StepResult> => {
                    const out: StepResult = await step({ ...r, waitMs: 0 });
                    if (g.screen === "loading") {
                        needs -= r.waitMs ?? 0;
                        if (needs <= 0) {
                            g.screen = "playing";
                        }
                    }
                    return out;
                };
            }
            return g;
        };
        const log: string[] = [];
        const found: FoundStart = await find(fakeGameDefinition(), browsers, trainer(), log);
        expect(found.verifiedOn).toEqual([2002]);
        expect(found.start.filter((s: InputStep): boolean => s.waitMs === 3000)).toHaveLength(2);
        expect(log.some((l: string): boolean => l.includes("on a fresh load (seed 1001) the steps stop at"))).toBe(true);
    });

    /** A game whose own start goes into practice ("#practice"), asked to be played online ("#online"). */
    function modesGame(): { open: () => GameBrowser; loads: () => number } {
        let loads: number = 0;
        class ModesGame extends MenuGame {
            async open(request: OpenRequest): Promise<OpenResult> {
                loads++;
                this.screen = "modes";
                return { url: request.url, title: "modes" };
            }

            async step(r: StepRequest): Promise<StepResult> {
                this.screen = r.clickOn ? r.clickOn.slice(1) : this.screen;
                return { raw: { text: this.screen } };
            }
        }
        return { open: (): GameBrowser => new ModesGame(), loads: (): number => loads };
    }

    it("leaves a start that goes into another mode than the one asked for, and looks for that one from the first screen, its loading wait kept", async (): Promise<void> => {
        const modes: ReturnType<typeof modesGame> = modesGame();
        const wait: InputStep = { waitMs: 2000, advanceMs: 500 };
        const prompts: string[] = [];
        const ask: (prompt: string) => Promise<string> = async (prompt: string): Promise<string> => {
            prompts.push(prompt);
            const screen: string = /\.\/start-(?:look-\d+|check-\d+)-(\w+)\.png[^]*$/.exec(prompt.split("NOW")[1] ?? prompt.split("no pause between them.")[1])?.[1] ?? "";
            return JSON.stringify(
                screen === "online"
                    ? { screen: "an online match", playing: true, step: null, why: "asked for" }
                    : screen === "practice"
                        ? { screen: "a match against bots", playing: false, restart: true, step: null, why: "online was asked for" }
                        : { screen: "the modes", playing: false, step: { clickOn: "#online" }, why: "asked for" }
            );
        };
        const game: GameDefinition = { ...fakeGameDefinition(), goal: "Play it online", start: [wait, { clickOn: "#practice" }] };
        const found: FoundStart = await new StartFinder({ openBrowser: modes.open, ask }).find({ game, workDir });
        expect(found.start).toEqual([wait, expect.objectContaining({ clickOn: "#online" })]);
        expect(found.added).toBe(1);
        // The start as it was, anew, and the check.
        expect(modes.loads()).toBe(3);
        expect(prompts[0]).toContain("a mode they name (online, against other people, included) is the one to take");
    });

    it("opens the game again with its clock running before it enters a match on a server, and says so with the start", async (): Promise<void> => {
        const requests: OpenRequest[] = [];
        const sent: string[] = [];
        class ServedGame extends MenuGame {
            async open(request: OpenRequest): Promise<OpenResult> {
                requests.push(request);
                this.screen = "modes";
                return { url: request.url, title: "modes" };
            }

            async step(r: StepRequest): Promise<StepResult> {
                if (r.clickOn) {
                    sent.push(`${r.clickOn} ${requests[requests.length - 1].freezeClock === false ? "running" : "frozen"}`);
                    this.screen = "online";
                }
                return { raw: { text: this.screen } };
            }
        }
        const ask: (prompt: string) => Promise<string> = async (prompt: string): Promise<string> =>
            JSON.stringify(
                /-online\.png/.test(prompt.split("NOW")[1] ?? prompt.split("no pause between them.")[1])
                    ? { screen: "an online match", playing: true, step: null, online: true, why: "x" }
                    : { screen: "the modes", playing: false, step: { clickOn: "#online" }, online: true, why: "asked for" }
            );
        const found: FoundStart = await new StartFinder({ openBrowser: (): GameBrowser => new ServedGame(), ask }).find({ game: { ...fakeGameDefinition(), goal: "Play it online", start: [] }, workDir });
        expect(found).toMatchObject({ online: true, added: 1 });
        expect(requests.map((r: OpenRequest): boolean => r.freezeClock === false)).toEqual([false, true, true]);
        expect(sent).toEqual(["#online running", "#online running"]);
        // Kept with the game; a way in found anew that is no such match takes the mark away.
        expect(withStart(fakeGameDefinition(), found)).toMatchObject({ online: true, startFound: true });
        expect(withStart({ ...fakeGameDefinition(), online: true }, { ...found, online: undefined }).online).toBeUndefined();
    });

    it("looks anew once: a game that leads to the other mode again is said, not gone round", async (): Promise<void> => {
        const modes: ReturnType<typeof modesGame> = modesGame();
        const ask: () => Promise<string> = async (): Promise<string> => JSON.stringify({ screen: "bots", playing: false, restart: true, step: null, why: "x" });
        await expect(new StartFinder({ openBrowser: modes.open, ask }).find({ game: { ...fakeGameDefinition(), start: [] }, workDir })).rejects.toThrow(/no way into the mode/);
        expect(modes.loads()).toBe(2);
    });

    it("asks once more when a reply's step is not one a start can take", async (): Promise<void> => {
        const t: ReturnType<typeof trainer> = trainer({ wrongOnce: true });
        const found: FoundStart = await find(fakeGameDefinition(), (): GameBrowser => new MenuGame(), t);
        expect(found.start[found.start.length - 1]).toEqual({ type: "Player", advanceMs: 500 });
        expect(t.prompts.some((p: string): boolean => /YOUR LAST STEP FAILED: the reply the step is not one a start can take: .*type/.test(p))).toBe(true);
    });

    it("tells the trainer a step the page refused, and goes on", async (): Promise<void> => {
        let first: boolean = true;
        const t: ReturnType<typeof trainer> = trainer();
        const ask: (prompt: string) => Promise<string> = async (prompt: string): Promise<string> => {
            if (first && prompt.includes("-menu.png")) {
                first = false;
                return JSON.stringify({ screen: "main menu", playing: false, step: { clickOn: "#missing" }, why: "guess" });
            }
            return t.ask(prompt);
        };
        const found: FoundStart = await new StartFinder({ openBrowser: (): GameBrowser => new MenuGame(), ask }).find({ game: fakeGameDefinition(), workDir });
        expect(found.start.map((s: InputStep): string | undefined => s.clickOn).filter(Boolean)).toEqual(["#new"]);
        expect(t.prompts.some((p: string): boolean => p.includes("YOUR LAST STEP FAILED: click #missing") && p.includes("is not shown on the page"))).toBe(true);
    });
});

/** An Android game's way in: a native dialog (its views read), a title drawn on the screen, then play. */
class AppGame extends MenuGame {
    async open(request: OpenRequest): Promise<OpenResult> {
        MenuGame.opened.push(request);
        this.screen = "dialog";
        return { url: request.url, title: "ai.ironbee.hopper" };
    }

    async step(r: StepRequest): Promise<StepResult> {
        const at: { x: number; y: number } | undefined = typeof r.click === "object" ? r.click : undefined;
        if (this.screen === "dialog" && at && at.x > 0.75 && at.y > 0.5 && at.y < 0.6) {
            this.screen = "title";
        } else if (this.screen === "title" && at) {
            this.screen = "playing";
        }
        const views: Record<string, unknown> =
            this.screen === "dialog" ? { text: "Welcome to Hopper · PLAY", clickables: [{ text: "PLAY", kind: "Button", at: { x: 0.808, y: 0.56 } }] } : { text: "", clickables: [] };
        return r.observe === false ? {} : { raw: { ...views, target: { selector: "the screen", box: { x: 0, y: 0, width: 720, height: 1280 } }, focused: null } };
    }
}

describe("StartFinder on an Android game", (): void => {
    let workDir: string;
    beforeEach((): void => {
        workDir = mkdtempSync(path.join(tmpdir(), "start-finder-app-"));
        MenuGame.opened = [];
    });
    afterEach((): void => rmSync(workDir, { recursive: true, force: true }));

    const app: GameDefinition = fakeGameDefinition({
        url: "android-app://ai.ironbee.hopper",
        android: { activity: ".MenuActivity" },
        perception: { adapter: Perception.PIXELS },
        score: { fromState: true, label: "blocks" },
    });

    it("reads the screen's views instead of a page, and taps where the trainer says", async (): Promise<void> => {
        const prompts: string[] = [];
        const ask = async (prompt: string): Promise<string> => {
            prompts.push(prompt);
            if (prompt.includes("They were run again on a fresh load")) {
                return JSON.stringify({ screen: "play", playing: /playing\.png/.test(prompt.split("what that run reached")[0]), why: "x" });
            }
            const shot: string = /Read the screenshot \.\/(\S+)/.exec(prompt)?.[1] ?? "";
            if (shot.endsWith("playing.png")) {
                return JSON.stringify({ screen: "play", playing: true, step: null, why: "it runs" });
            }
            if (shot.endsWith("dialog.png")) {
                return JSON.stringify({ screen: "welcome dialog", playing: false, step: { click: { x: 0.808, y: 0.56 } }, why: "PLAY" });
            }
            return JSON.stringify({ screen: "title", playing: false, step: { click: { x: 0.5, y: 0.45 } }, why: "tap to start" });
        };
        const found: FoundStart = await new StartFinder({ openBrowser: (): GameBrowser => new AppGame(), ask }).find({ game: app, workDir });
        expect(found.start).toEqual([{ click: { x: 0.808, y: 0.56 }, advanceMs: 1000 }, { click: { x: 0.5, y: 0.45 }, advanceMs: 1000 }]);
        expect(MenuGame.opened[0]).toMatchObject({ url: "android-app://ai.ironbee.hopper", android: { look: true } });
        expect(MenuGame.opened[0].read).toBeUndefined();
        expect(prompts[0]).toContain("an Android game");
        expect(prompts[0]).toContain('"at":{"x":0.808,"y":0.56}');
        expect(prompts[0]).not.toContain("clickOn");
    });

    it("refuses a step that acts on a page", (): void => {
        expect((): unknown => verdictOf(JSON.stringify({ screen: "menu", playing: false, step: { clickOn: "#play" } }), app)).toThrow(/not one a start can take.*clickOn/);
    });
});

describe("the start finder's pieces", (): void => {
    it("reads a reply: play, or the next step checked as a start's step (a second of game time when none is named)", (): void => {
        const game: GameDefinition = fakeGameDefinition();
        expect(verdictOf('{"screen":"level","playing":true,"step":null}', game)).toMatchObject({ playing: true, screen: "level" });
        expect(verdictOf('{"screen":"menu","playing":false,"step":{"press":["Enter"]}}', game).step).toEqual({ press: ["Enter"], advanceMs: 1000 });
        expect(verdictOf('{"screen":"menu","playing":false}', game, false)).toMatchObject({ playing: false });
        expect((): unknown => verdictOf('{"screen":"menu","playing":false}', game)).toThrow(/names no step/);
        expect((): unknown => verdictOf('{"playing":false,"step":{"type":"ğ"}}', game)).toThrow(/not one a start can take/);
        expect((): unknown => verdictOf('{"playing":false,"step":{"advanceMs":0}}', game)).toThrow(/does nothing/);
    });

    it("writes a page expression that compiles, the game's own read inside it", (): void => {
        const expression: string = lookExpression("window.game.state()", "#c");
        expect((): unknown => new Function(`return ${expression};`)).not.toThrow();
        expect(expression).toContain("window.game.state()");
        expect((): unknown => new Function(`return ${lookExpression(undefined, undefined)};`)).not.toThrow();
    });

    it("says a step in words", (): void => {
        expect(describeStep({ clickOn: "#play", type: "Player", waitMs: 2000, advanceMs: 1000 })).toBe('click #play, type "Player", wait 2000 ms, run 1000 ms');
        expect(describeStep({ typeFrom: "window.level" })).toBe("type what window.level gives");
    });
});
