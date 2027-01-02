import { gameFrame } from "../../../src/devtools-plugin/game-frame";
import { GamePageState } from "../../../src/devtools-plugin/state";
import { installQuickTurns } from "../../../src/devtools-plugin/page/turns";
import { browserDefaults } from "../../../src/devtools/daemon";

import vm from "vm";

/** A document: the frames in it, the one that fills it, whether it draws on a canvas. */
class FakeFrame {
    asked: number = 0;
    focused: number = 0;
    detached: boolean = false;
    big: FakeFrame | undefined;

    constructor(
        readonly children: FakeFrame[] = [],
        readonly canvas: boolean = false
    ) {}

    childFrames(): FakeFrame[] {
        return this.children;
    }

    isDetached(): boolean {
        return this.detached;
    }

    async evaluate(): Promise<boolean> {
        this.asked++;
        return this.canvas;
    }

    async evaluateHandle(): Promise<unknown> {
        this.asked++;
        const inner: FakeFrame | undefined = this.big;
        return {
            asElement: (): unknown =>
                inner
                    ? {
                          contentFrame: async (): Promise<FakeFrame> => inner,
                          focus: async (): Promise<void> => {
                              inner.focused++;
                          },
                      }
                    : null,
        };
    }
}

describe("the document a game runs in", (): void => {
    const find = (main: FakeFrame, state: Partial<GamePageState>): Promise<unknown> =>
        gameFrame({ mainFrame: (): FakeFrame => main } as unknown as Parameters<typeof gameFrame>[0], state as GamePageState);

    it("is the page itself when it has no frames: nothing is asked of it", async (): Promise<void> => {
        const main: FakeFrame = new FakeFrame([], true);
        expect(await find(main, {})).toBe(main);
        expect(main.asked).toBe(0);
    });

    it("is the page beside small frames, and beside a big one that draws nothing (a consent wall)", async (): Promise<void> => {
        const main: FakeFrame = new FakeFrame([new FakeFrame([], true)], true);
        expect(await find(main, {})).toBe(main);
        const wall: FakeFrame = new FakeFrame();
        const walled: FakeFrame = new FakeFrame([wall], true);
        walled.big = wall;
        expect(await find(walled, {})).toBe(walled);
        expect(wall.focused).toBe(0);
    });

    it("is the frame that fills the page and draws, a frame in a frame too: given the focus once, kept until it is gone", async (): Promise<void> => {
        const game: FakeFrame = new FakeFrame([], true);
        const player: FakeFrame = new FakeFrame([game]);
        player.big = game;
        const main: FakeFrame = new FakeFrame([player], true);
        const state: Partial<GamePageState> = {};
        // Not there until its "Play" is clicked.
        expect(await find(main, state)).toBe(main);
        main.big = player;
        expect(await find(main, state)).toBe(game);
        expect(await find(main, state)).toBe(game);
        expect([player.focused, game.focused]).toEqual([1, 1]);
        game.detached = true;
        main.big = undefined;
        expect(await find(main, state)).toBe(main);
    });
});

describe("the frozen clock's turns", (): void => {
    /** A page's clock, and how each turn after a timer was given: the browser's setTimeout, or a message. */
    function clockPage(): { controller: { _now: { ticks: number }; _realTime?: object; _embedder: { setTimeout: (task: () => void, timeout?: number) => () => void } }; real: () => number; messages: () => number } {
        const context: vm.Context = vm.createContext({});
        vm.runInContext(
            `var real = 0, messages = 0;
             function MessageChannel() { const me = this; this.port1 = {}; this.port2 = { postMessage() { messages++; me.port1.onmessage(); } }; }
             var __pwClock = { controller: { _now: { ticks: 0 }, _embedder: { setTimeout(task) { real++; task(); return () => {}; } } } };
             (${installQuickTurns.toString()})();`,
            context
        );
        return { controller: vm.runInContext("__pwClock.controller", context), real: (): number => vm.runInContext("real", context), messages: (): number => vm.runInContext("messages", context) };
    }

    it("are the browser's for the first timers of a frame, and wait for nothing after them", (): void => {
        const page: ReturnType<typeof clockPage> = clockPage();
        let ran: number = 0;
        for (let i: number = 0; i < 100; i++) {
            page.controller._embedder.setTimeout((): void => {
                ran++;
            });
        }
        expect([ran, page.real(), page.messages()]).toEqual([100, 8, 92]);
        // The next frame has its own.
        page.controller._now.ticks = 16;
        page.controller._embedder.setTimeout((): void => {});
        expect(page.real()).toBe(9);
    });

    it("are left alone with a delay of their own, and on a running clock", (): void => {
        const page: ReturnType<typeof clockPage> = clockPage();
        for (let i: number = 0; i < 20; i++) {
            page.controller._embedder.setTimeout((): void => {}, 100);
        }
        page.controller._realTime = {};
        for (let i: number = 0; i < 20; i++) {
            page.controller._embedder.setTimeout((): void => {});
        }
        expect([page.real(), page.messages()]).toEqual([40, 0]);
    });
});

describe("the browser a daemon is started with", (): void => {
    it("has one scale for every frame, beside the launch arguments there are, unless they set it", (): void => {
        const args = (base: NodeJS.ProcessEnv): string | undefined => browserDefaults(base, { chromeInstalled: false }).BROWSER_LAUNCH_ARGS;
        expect(args({})).toBe("--force-device-scale-factor=1");
        expect(args({ BROWSER_LAUNCH_ARGS: "--mute-audio" })).toBe("--mute-audio,--force-device-scale-factor=1");
        expect(args({ BROWSER_LAUNCH_ARGS: "--force-device-scale-factor=2" })).toBeUndefined();
    });
});
