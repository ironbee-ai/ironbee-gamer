/**
 * How a game is played, written by the trainer when the person adding it left it empty: the controls, the aim, what
 * ends a game. It is the game's `goal`, what the trainer and the engine are told the game is, so it is written before
 * a first training sets the game up (Improver.howPlayed), and saved with the game. A game whose code the page reader
 * read has it already (its proposal's `goal`); this is for the others: read by its pixels, an Android game, one added by
 * hand.
 *
 * The game is opened as it is played and its start run; the page's text is kept on the way (a title screen often says
 * the keys). Then the usual inputs are tried one after another, a screenshot after each: what the game does with a key
 * is seen, not guessed. The trainer reads the screenshots, the text and what could be collected of the page's code, and
 * replies the text, with one more ask when the reply holds none.
 */

import { GameBrowser } from "../devtools/client";
import { Adapter, androidPackageOf, OpenRequest, ProbeResult, StepRequest, StepResult } from "../devtools/protocol";
import { openRequest } from "../game/open";
import { GameDefinition } from "../game/types";
import { inputSteps } from "../play/rounds";
import { parseJsonObject, TrainerError } from "../train/claude";
import { collectPageCode, goalOf } from "./page-reader";
import { lookExpression } from "./start-finder";

import { mkdirSync, writeFileSync } from "fs";
import path from "path";

/** Game time an input is held, and what runs after it before the next. */
const TRY_MS: number = 600;
/** The text shown on the way in, at most. */
const MAX_TEXT_CHARS: number = 3_000;

interface Try {
    what: string;
    step: StepRequest;
}

const PAGE_TRIES: Try[] = [
    { what: "nothing", step: {} },
    { what: "ArrowUp held", step: { hold: ["ArrowUp"] } },
    { what: "ArrowLeft held", step: { hold: ["ArrowLeft"] } },
    { what: "ArrowRight held", step: { hold: ["ArrowRight"] } },
    { what: "ArrowDown held", step: { hold: ["ArrowDown"] } },
    { what: "Space held", step: { hold: ["Space"] } },
    { what: "w held", step: { hold: ["w"] } },
    { what: "a held", step: { hold: ["a"] } },
    { what: "d held", step: { hold: ["d"] } },
    { what: "s held", step: { hold: ["s"] } },
    { what: "a click in the middle", step: { hold: [], click: true } },
    { what: "nothing", step: { hold: [] } },
];

const swipe: (x: number, y: number) => StepRequest = (x: number, y: number): StepRequest => ({
    swipe: { from: { x: 0.5 - x, y: 0.6 - y }, to: { x: 0.5 + x, y: 0.6 + y }, ms: 200 },
});

const APP_TRIES: Try[] = [
    { what: "nothing", step: {} },
    { what: "a tap in the middle", step: { click: true } },
    { what: "a tap on the left", step: { click: { x: 0.2, y: 0.7 } } },
    { what: "a tap on the right", step: { click: { x: 0.8, y: 0.7 } } },
    { what: "a swipe to the left", step: swipe(-0.25, 0) },
    { what: "a swipe to the right", step: swipe(0.25, 0) },
    { what: "a swipe up", step: swipe(0, -0.2) },
    { what: "a swipe down", step: swipe(0, 0.2) },
    { what: "nothing", step: {} },
];

export interface GoalWriterDeps {
    openBrowser(): GameBrowser;
    ask(prompt: string, workDir: string, signal?: AbortSignal): Promise<string>;
    /** Downloads a script (default: fetch); tests replace it. */
    fetchText?(url: string): Promise<string>;
}

export interface WriteGoalOptions {
    game: GameDefinition;
    /** The game's own perception script (a custom perception), installed as a play installs it. */
    customScript?: string;
    workDir: string;
    signal?: AbortSignal;
    onPhase?(text: string): void;
}

interface Seen {
    texts: string[];
    shots: Array<{ what: string; shot: string }>;
    files: Array<{ path: string; what: string }>;
}

export function goalPrompt(game: GameDefinition, seen: Seen, problem?: string): string {
    const android: boolean = androidPackageOf(game.url) !== undefined;
    return `You are writing how a game is played, for an automated player that has never seen it: its controls, its aim, and what ends a game.

GAME: ${game.name} (${game.url})
The score counts: ${game.score.label}

The game was opened, got into its play, and the usual inputs were tried one after another, ${TRY_MS} ms each, in this order. Read each screenshot, and compare it with the one before to see what the input did:
${seen.shots.map((s: { what: string; shot: string }, i: number): string => `  ${i + 1}. ${s.what}: ./${s.shot}`).join("\n")}

The text ${android ? "of the app's views" : "the page showed"} on the way in and while it was played (often it names the controls): ${JSON.stringify(seen.texts)}
${seen.files.length ? `\nThe page's code, in ./scripts. Look there for the keys and the pointer events the game listens to, and for what scores and what ends a game:\n${seen.files.map((f: { path: string; what: string }): string => `  - ${f.path}: ${f.what}`).join("\n")}\n` : ""}${problem ? `\nYOUR LAST REPLY COULD NOT BE USED: ${problem}\n` : ""}
Write two or three plain sentences, 600 characters at most, as a player would be told: which ${android ? "taps or swipes" : "keys or clicks"} do what, the aim, and what ends a game. Only what the text, the code or the screenshots show, or what you know of this very game; leave out what you are not sure of. No strategy.

Reply with ONLY a JSON object: {"goal": "<how the game is played>"}`;
}

export class GoalWriter {
    constructor(private readonly deps: GoalWriterDeps) {}

    async write(options: WriteGoalOptions): Promise<string> {
        const { game, workDir } = options;
        mkdirSync(workDir, { recursive: true });
        options.onPhase?.("working out how the game is played");
        const seen: Seen = await this.look(options);
        let problem: string | undefined;
        for (let attempt: number = 1; attempt <= 2; attempt++) {
            const prompt: string = goalPrompt(game, seen, problem);
            writeFileSync(path.join(workDir, `goal-prompt-${attempt}.md`), prompt);
            const reply: string = await this.deps.ask(prompt, workDir, options.signal);
            try {
                const goal: string | undefined = goalOf(parseJsonObject(reply).goal);
                if (goal) {
                    return goal;
                }
                problem = "it holds no goal";
            } catch (err: unknown) {
                problem = err instanceof Error ? err.message : String(err);
            }
        }
        throw new TrainerError(`the trainer could not say how the game is played: ${problem}`);
    }

    /** The game got into its play, the inputs tried: the screens, the text shown, the page's code. */
    private async look(options: WriteGoalOptions): Promise<Seen> {
        const { game, workDir } = options;
        const android: boolean = androidPackageOf(game.url) !== undefined;
        const base: OpenRequest = openRequest(game, { ...(options.customScript ? { customScript: options.customScript } : {}) });
        const request: OpenRequest = base.android
            ? { ...base, android: { ...base.android, look: true } }
            : { ...base, adapters: [...new Set([...(base.adapters ?? []), Adapter.PROBE])], read: lookExpression(undefined, game.clickTarget) };
        const seen: Seen = { texts: [], shots: [], files: [] };
        let chars: number = 0;
        const step: (s: StepRequest) => Promise<void> = async (s: StepRequest): Promise<void> => {
            if (options.signal?.aborted) {
                throw new Error("stopped");
            }
            const result: StepResult = await browser.step(s);
            const text: string = String((result.raw as { text?: unknown } | null | undefined)?.text ?? "").trim();
            if (text && !seen.texts.includes(text) && chars + text.length <= MAX_TEXT_CHARS) {
                seen.texts.push(text);
                chars += text.length;
            }
        };
        const browser: GameBrowser = this.deps.openBrowser();
        try {
            await browser.open(request);
            await step({ advanceMs: 0 });
            for (const s of inputSteps(game.start)) {
                await step(s);
            }
            if (!android) {
                // Once the start has led to the game: a menu may be another page, or the site's around the game's frame. The
                // code helps, it is not needed: a page that gives none is told by its screens.
                const probe: ProbeResult | undefined = await browser.probe({ sources: true }).catch((): undefined => undefined);
                seen.files = probe ? await collectPageCode(probe, game.url, workDir, this.deps.fetchText).catch((): Seen["files"] => []) : [];
            }
            for (const [i, t] of (android ? APP_TRIES : PAGE_TRIES).entries()) {
                await step({ ...t.step, advanceMs: TRY_MS });
                const file: string | undefined = await browser.screenshot(workDir, `goal-try-${i + 1}`).catch((): undefined => undefined);
                if (file) {
                    seen.shots.push({ what: t.what, shot: path.basename(file) });
                }
            }
        } finally {
            await browser.close();
        }
        return seen;
    }
}
