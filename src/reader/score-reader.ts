/**
 * An Android game's score as the game shows it, read off its screen: the trainer writes the score expression ONCE, from
 * the screen's text (`ocr`: each line and where it is) on screens of the game being played, and it stays the game's —
 * the tuner never sees it as a state field nor rewrites it. A score the extractor counts is the tuner's to get wrong:
 * Stack Tower 3D's first version counted a landing at every change of a block's colour, measured 76.7 (random play 629),
 * and training turned away the versions that counted right (24.7, 1.0) as worse.
 *
 * The game is opened as it is played, its start run, then played blind (taps here and there) for a while, its screen's
 * text read every half second and a screenshot taken now and then; the trainer reads them and replies an expression over
 * (raw, memory, ocr) giving `{ score, over? }`. It is run over the screens read, in order (its memory carried): it must
 * not throw and must read a number from most of them — one repair round with what it gave, else no reader.
 */

import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { GameBrowser } from "../devtools/client";
import { ScreenLine, StepResult } from "../devtools/protocol";
import { openRequest } from "../game/open";
import { GameDefinition } from "../game/types";
import { inputSteps } from "../play/rounds";
import { Evaluator } from "../play/sandbox";
import { parseJsonObject, TrainerError } from "../train/claude";

/** Game time between two readings of the screen while the game is played blind, and how many. */
const READ_EVERY_MS: number = 500;
const READINGS: number = 40;
/** A screenshot every so many readings (the trainer Reads them beside the text). */
const SHOT_EVERY: number = 8;
/** The share of the screens the expression must read a number from. */
const MIN_READ_SHARE: number = 0.5;

export interface ScoreReaderDeps {
    openBrowser(): GameBrowser;
    ask(prompt: string, workDir: string, signal?: AbortSignal): Promise<string>;
}

export interface WriteScoreOptions {
    game: GameDefinition;
    workDir: string;
    signal?: AbortSignal;
    onLog?(line: string): void;
}

/** One reading: when, the screen's text, and the screenshot taken then (a file in the work directory). */
interface Screen {
    t: number;
    ocr: ScreenLine[];
    raw: unknown;
    shot?: string;
}

export interface WrittenScore {
    expression: string;
    /** What it read on the screens, in order. */
    readings: Array<{ t: number; score: number | null; over: boolean | null }>;
}

function prompt(game: GameDefinition, screens: Screen[], problem: string | undefined): string {
    const text: string = screens.map((s: Screen): string => `t=${s.t} ms${s.shot ? ` (./${s.shot})` : ""}: ${JSON.stringify(s.ocr.map((l: ScreenLine): Array<string | number> => [l.text, l.x, l.y, l.w, l.h]))}`).join("\n");
    return `You are writing the score reader of an Android game: one JavaScript expression that reads the score as the game shows it on its screen. It measures every version of the game's profile, so it must read the game's own number, never compute one.

GAME: ${game.name}
How it is played: "${game.goal}"
The score counts: ${game.score.label}

The game was played blind (taps here and there) and its screen's text read every ${READ_EVERY_MS} ms of game time (macOS's text recognition). Each line below is one reading: its time, a screenshot when one was taken (Read it to see where the score is), and the lines of text found as [text, x, y, w, h] — where each is, as fractions of the screen from its top left:
${text}
${problem ? `\nYOUR LAST EXPRESSION FAILED: ${problem}\n` : ""}
Write an expression over \`raw\` (the screen as a colour grid — you will rarely need it), \`memory\` (an object kept across the game's readings) and \`ocr\` (the last reading's lines as objects { text, confidence, x, y, w, h }, null before the first) that returns { score: <number>, over?: <boolean> }:
- score: the game's own score as its screen shows it — find it by WHERE it is (a line in the score's place) and/or by a label beside it ("Score 120", "BEST 3" is not the score), its digits parsed (a letter O read for a zero is a zero). When this reading shows no score (a menu, a moment the text was not found), return the last score read (keep it in memory), 0 before any.
- over: true only when the screen says the game has ended (GAME OVER, Try again, a final score panel); leave it out when you cannot tell — the profile's own state says it then.
It runs in a bare sandbox: plain JavaScript, no DOM, no console, a few ms at most.

Reply with ONLY a JSON object: {"expression": "<the expression>", "why": "<where the score is and how you read it, one sentence>"}`;
}

export class ScoreReaderWriter {
    constructor(private readonly deps: ScoreReaderDeps) {}

    /** The screens of the game played blind: their text, the raw input, a screenshot now and then. */
    private async screens(game: GameDefinition, workDir: string, signal: AbortSignal | undefined): Promise<Screen[]> {
        const browser: GameBrowser = this.deps.openBrowser();
        const screens: Screen[] = [];
        try {
            await browser.open(openRequest(game, {}));
            for (const s of inputSteps(game.start)) {
                await browser.step(s);
            }
            let t: number = 0;
            for (let i: number = 0; i < READINGS; i++) {
                if (signal?.aborted) {
                    throw new Error("stopped");
                }
                // A tap now and then, here and there: what changes the score, ends a game, or does nothing.
                const tap: boolean = i % 3 === 1;
                const result: StepResult = await browser.step({
                    ...(tap ? { click: { x: 0.2 + ((i * 37) % 60) / 100, y: 0.3 + ((i * 53) % 50) / 100 } } : {}),
                    advanceMs: READ_EVERY_MS,
                    ocr: true,
                });
                t += READ_EVERY_MS;
                const screen: Screen = { t, ocr: result.ocr ?? [], raw: result.raw ?? null };
                if (i % SHOT_EVERY === 0 || i === READINGS - 1) {
                    const file: string | undefined = await browser.screenshot(workDir, `score-screen-${t}`).catch((): undefined => undefined);
                    if (file) {
                        screen.shot = path.basename(file);
                    }
                }
                screens.push(screen);
            }
        } finally {
            await browser.close();
        }
        return screens;
    }

    /** The expression run over the screens in order (its memory carried): what it read, or why it cannot be kept. */
    static check(expression: string, screens: Screen[]): { readings: WrittenScore["readings"]; problem?: string } {
        let evaluator: Evaluator;
        try {
            evaluator = new Evaluator(expression);
        } catch (err: unknown) {
            return { readings: [], problem: `it does not compile: ${err instanceof Error ? err.message : String(err)}` };
        }
        const readings: WrittenScore["readings"] = [];
        for (const s of screens) {
            let value: unknown;
            try {
                value = evaluator.value(s.raw, s.ocr);
            } catch (err: unknown) {
                return { readings, problem: `at t=${s.t} ms it threw: ${err instanceof Error ? err.message : String(err)}` };
            }
            const v: { score?: unknown; over?: unknown } = (value ?? {}) as { score?: unknown; over?: unknown };
            readings.push({
                t: s.t,
                score: typeof v.score === "number" && Number.isFinite(v.score) ? v.score : null,
                over: typeof v.over === "boolean" ? v.over : null,
            });
        }
        const read: number = readings.filter((r: { score: number | null }): boolean => r.score !== null).length;
        if (read < MIN_READ_SHARE * screens.length) {
            return { readings, problem: `it read a number on ${read} of ${screens.length} screens (it gave: ${JSON.stringify(readings.slice(0, 12))})` };
        }
        return { readings };
    }

    async write(options: WriteScoreOptions): Promise<WrittenScore> {
        const { game, workDir } = options;
        mkdirSync(workDir, { recursive: true });
        const log: (line: string) => void = (line: string): void => options.onLog?.(line);
        log(`reading ${game.name}'s screens for its score (${READINGS} readings, ${READ_EVERY_MS} ms apart)`);
        const screens: Screen[] = await this.screens(game, workDir, options.signal);
        if (!screens.some((s: Screen): boolean => s.ocr.length > 0)) {
            throw new TrainerError("no text was read on the game's screens: its score cannot be read off them");
        }
        let problem: string | undefined;
        for (let attempt: number = 0; attempt < 2; attempt++) {
            const asked: string = prompt(game, screens, problem);
            writeFileSync(path.join(workDir, `score-reader-prompt-${attempt + 1}.md`), asked);
            const reply: Record<string, unknown> = parseJsonObject(await this.deps.ask(asked, workDir, options.signal));
            const expression: string = typeof reply.expression === "string" ? reply.expression.trim() : "";
            if (!expression) {
                problem = "the reply names no expression";
                continue;
            }
            const checked: { readings: WrittenScore["readings"]; problem?: string } = ScoreReaderWriter.check(expression, screens);
            if (!checked.problem) {
                log(`score reader: ${typeof reply.why === "string" ? reply.why : "written"} — read ${checked.readings.map((r: { score: number | null }): number | null => r.score).join(", ")}`);
                return { expression, readings: checked.readings };
            }
            problem = checked.problem;
            log(`score reader: ${problem}`);
        }
        throw new TrainerError(`no score reader: ${problem}`);
    }
}
