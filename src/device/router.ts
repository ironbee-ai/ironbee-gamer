/**
 * One `GameBrowser` for any game: an Android game (`android-app://…`) is played on an emulator (AndroidGame), any other
 * in the DevTools browser. The callers that open games (play, training, measuring, distilling) keep their one
 * `openBrowser()`: which one a session is is known only at its `open`, and every later call goes to that one.
 */

import { GameBrowser, RecordingStopped } from "../devtools/client";
import { androidPackageOf, OpenRequest, OpenResult, ProbeResult, SpriteCropsResult, StepRequest, StepResult } from "../devtools/protocol";

export class GameRouter implements GameBrowser {
    private chosen: GameBrowser | undefined;
    private androidGame: GameBrowser | undefined;

    constructor(
        private readonly browser: GameBrowser,
        private readonly android: () => GameBrowser
    ) {}

    private get current(): GameBrowser {
        return this.chosen ?? this.browser;
    }

    async open(request: OpenRequest): Promise<OpenResult> {
        if (androidPackageOf(request.url) !== undefined) {
            this.androidGame ??= this.android();
            this.chosen = this.androidGame;
        } else {
            this.chosen = this.browser;
        }
        return this.chosen.open(request);
    }

    step(request: StepRequest): Promise<StepResult> {
        return this.current.step(request);
    }

    probe(options?: { sources?: boolean }): Promise<ProbeResult> {
        return this.current.probe(options);
    }

    spriteCrops(keys: string[]): Promise<SpriteCropsResult> {
        return this.current.spriteCrops(keys);
    }

    screenshot(dir: string, name: string): Promise<string | undefined> {
        return this.current.screenshot(dir, name);
    }

    screenImage(width: number): Promise<Buffer | undefined> {
        return this.current.screenImage ? this.current.screenImage(width) : Promise.resolve(undefined);
    }

    startRecording(outputDir?: string): Promise<void> {
        return this.current.startRecording(outputDir);
    }

    stopRecording(): Promise<RecordingStopped> {
        return this.current.stopRecording();
    }

    async close(): Promise<void> {
        await Promise.all([this.browser.close(), this.androidGame?.close() ?? Promise.resolve()]);
    }
}
