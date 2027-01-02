/**
 * The way into a game's play, found by the trainer: a title screen, a "New game", an episode and a skill to pick, a name
 * to type, a loading screen to wait out — what a player goes through before the game is played. A start picked by hand
 * in the wizard (one key, one click) may stop on a menu, and a game set up on its menu learns the menu (an
 * episode choice was once sampled as the play).
 *
 * The game is opened as it is played (its perception, the clock frozen, its boot) and its `start` run; then, a step at a
 * time, the trainer is shown the screen (a screenshot), the page's own text, the elements a click can aim at (each with a
 * selector) and the game's own reading, says what the screen is, and names the next input — keys, a click on the game, a
 * click on a page element, text typed, time waited — until it says the game is being played. The steps are then run
 * again on a fresh load of another seed, back to back as a start runs (no trainer between them: what took the minutes the
 * trainer thought may not be done), and kept only when the trainer says that screen is play too; else it goes on from
 * there. Kept, the game's `start` is the steps and `startFound` marks it.
 */

import { GameBrowser } from "../devtools/client";
import { androidPackageOf, OpenRequest, StepRequest, StepResult, SwipePath } from "../devtools/protocol";
import { openRequest } from "../game/open";
import { GameDefinition, InputStep } from "../game/types";
import { validateGame } from "../game/validate";
import { inputSteps } from "../play/rounds";
import { parseJsonObject, TrainerError, TrainerRefusedError } from "../train/claude";

import { mkdirSync, writeFileSync } from "fs";
import path from "path";

/** New steps the trainer may add, at most: a title, a few menus, a name, the loading screens between them. */
export const MAX_START_STEPS: number = 16;
/** Fresh loads the steps are checked on: one that does not reach play is gone on from, then checked on the next. */
const VERIFY_SEEDS: number = 2;
/** Game time a step runs when the trainer names none: enough for a menu to answer. */
const DEFAULT_STEP_MS: number = 1_000;
/** What of the page the trainer is shown, at most: the text, the game's own reading. */
const MAX_TEXT_CHARS: number = 1_500;
const MAX_READING_CHARS: number = 1_500;
const MAX_CLICKABLES: number = 30;

export interface StartFinderDeps {
    openBrowser(): GameBrowser;
    ask(prompt: string, workDir: string, signal?: AbortSignal): Promise<string>;
}

export interface FindStartOptions {
    game: GameDefinition;
    /** The game's own perception script (a custom perception), installed as a play installs it. */
    customScript?: string;
    workDir: string;
    signal?: AbortSignal;
    onPhase?(text: string): void;
    onLog?(line: string): void;
}

export interface FoundStart {
    /** The game's start: its own steps, then the ones the trainer added. */
    start: InputStep[];
    /** Steps the trainer added (0: the start already reached play). */
    added: number;
    /** The seeds whose fresh load the start was checked to reach play on. */
    verifiedOn: number[];
    /** What the trainer said the screen is once played. */
    screen: string;
    /** The steps lead to a match on a server: it is played with the clock running. */
    online?: boolean;
}

/** What the page shows a step's trainer: its text, what can be clicked, the game's own reading. */
interface Look {
    text?: string;
    /** A page's elements (each with a selector), or an app's views (each where a tap lands on it). */
    clickables?: Array<{ selector?: string; text: string; tag?: string; kind?: string; at?: { x: number; y: number } }>;
    target?: { selector: string; box: { x: number; y: number; width: number; height: number } } | null;
    focused?: string | null;
    game?: unknown;
}

interface Verdict {
    screen: string;
    playing: boolean;
    step?: InputStep;
    /** In the play of another mode than the one asked for, with no step out of it: the steps are looked for anew. */
    restart?: boolean;
    /** What the step leads to, or what is played, is a match on a server (none: the reply does not say). */
    online?: boolean;
    why: string;
}

/**
 * The page expression a look is read with: the visible text, the elements a click can aim at (each with a selector
 * that finds it again: its id, else its place under the nearest ancestor with one), the click target's box, what has the
 * focus, and the game's own reading (its perception read, when the game has one) — never throwing.
 */
export function lookExpression(gameRead: string | undefined, clickTarget: string | undefined): string {
    return `(() => {
    const out = {};
    const selectorOf = (el) => {
        try {
            const parts = [];
            let node = el;
            while (node && node !== document.body && node !== document.documentElement) {
                if (node.id && document.querySelectorAll('#' + CSS.escape(node.id)).length === 1) { return ['#' + CSS.escape(node.id), ...parts].join(' > '); }
                let n = 1;
                for (let s = node.previousElementSibling; s; s = s.previousElementSibling) { if (s.localName === node.localName) { n++; } }
                parts.unshift(node.localName + ':nth-of-type(' + n + ')');
                node = node.parentElement;
            }
            return ['body', ...parts].join(' > ');
        } catch (e) { return null; }
    };
    const shown = (el) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) { return false; }
        const c = getComputedStyle(el);
        return c.visibility !== 'hidden' && c.display !== 'none' && Number(c.opacity) > 0;
    };
    try { out.text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, ${MAX_TEXT_CHARS}); } catch (e) { out.text = ''; }
    try {
        const seen = new Set();
        out.clickables = [];
        for (const el of document.querySelectorAll('button, a[href], [role=button], [role=menuitem], input, select, textarea, [onclick], [tabindex]:not([tabindex="-1"]), canvas')) {
            if (out.clickables.length >= ${MAX_CLICKABLES} || seen.has(el) || !shown(el)) { continue; }
            seen.add(el);
            const selector = selectorOf(el);
            if (!selector) { continue; }
            const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
            out.clickables.push({ selector, text, tag: el.localName + (el.type ? '[' + el.type + ']' : '') });
        }
    } catch (e) { out.clickables = []; }
    try {
        // In a frame (the game's, inside a site's page) that does not have it, clicks land on the largest canvas.
        const sizeOf = (c) => { const r = c.getBoundingClientRect(); return r.width * r.height; };
        const t = document.querySelector(${JSON.stringify(clickTarget ?? "canvas")}) || (window !== window.top ? [...document.querySelectorAll('canvas')].sort((a, b) => sizeOf(b) - sizeOf(a))[0] || document.body : null);
        if (t) { const r = t.getBoundingClientRect(); out.target = { selector: t.matches(${JSON.stringify(clickTarget ?? "canvas")}) ? ${JSON.stringify(clickTarget ?? "canvas")} : selectorOf(t), box: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } }; } else { out.target = null; }
    } catch (e) { out.target = null; }
    try { const a = document.activeElement; out.focused = a && a !== document.body ? (selectorOf(a) || a.localName) : null; } catch (e) { out.focused = null; }
    ${gameRead
        ? `try { const g = (${gameRead}); const s = JSON.stringify(g); out.game = s && s.length > ${MAX_READING_CHARS} ? s.slice(0, ${MAX_READING_CHARS}) + '…' : g; } catch (e) { out.game = { error: String(e && e.message || e) }; }`
        : ""}
    return out;
})()`;
}

/** The trainer's reply: what the screen is, whether it is play, and the next step when it is not (a check's reply names none). */
export function verdictOf(text: string, game: GameDefinition, stepWanted: boolean = true): Verdict {
    const raw: Record<string, unknown> = parseJsonObject(text);
    const playing: boolean = raw.playing === true;
    const screen: string = typeof raw.screen === "string" && raw.screen.trim() ? raw.screen.trim() : "unknown";
    const why: string = typeof raw.why === "string" ? raw.why : "";
    const online: { online?: boolean } = typeof raw.online === "boolean" ? { online: raw.online } : {};
    if (!playing && stepWanted && raw.restart === true) {
        return { screen, playing, restart: true, ...online, why };
    }
    if (playing || !stepWanted || raw.step === null || raw.step === undefined) {
        if (!playing && stepWanted) {
            throw new TrainerError("the reply says the game is not played yet but names no step");
        }
        return { screen, playing, ...online, why };
    }
    // A step is checked as a start's step is (keys, a click, a selector, text, times); its game time defaults to a second.
    const asked: Record<string, unknown> = typeof raw.step === "object" ? { ...(raw.step as Record<string, unknown>) } : {};
    if (asked.advanceMs === undefined) {
        asked.advanceMs = DEFAULT_STEP_MS;
    }
    let step: InputStep;
    try {
        step = (validateGame({ ...game, start: [asked] }).start as InputStep[])[0];
    } catch (err: unknown) {
        throw new TrainerError(`the step is not one a start can take: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!step.press && !step.click && !step.swipe && !step.clickOn && !step.type && !step.hold && !step.waitMs && !step.advanceMs) {
        throw new TrainerError("the step does nothing");
    }
    return { screen, playing, step, ...online, why };
}

/** A step in words, for the log. */
export function describeStep(s: InputStep): string {
    const parts: string[] = [];
    if (s.press) {
        parts.push(`press ${s.press.join(" ")}`);
    }
    if (s.hold) {
        parts.push(`hold ${s.hold.join(" ") || "nothing"}`);
    }
    if (s.click) {
        parts.push(s.click === true ? "click the game" : `click the game at ${s.click.x.toFixed(2)}, ${s.click.y.toFixed(2)}`);
    }
    if (s.swipe) {
        const paths: SwipePath[] = Array.isArray(s.swipe) ? s.swipe : [s.swipe];
        parts.push(
            paths
                .map((p: SwipePath): string => `swipe from ${p.from.x.toFixed(2)}, ${p.from.y.toFixed(2)} to ${p.to.x.toFixed(2)}, ${p.to.y.toFixed(2)}`)
                .join(" and ")
        );
    }
    if (s.clickOn) {
        parts.push(`click ${s.clickOn}`);
    }
    if (s.type) {
        parts.push(`type "${s.type}"`);
    }
    if (s.typeFrom) {
        parts.push(`type what ${s.typeFrom} gives`);
    }
    if (s.waitMs) {
        parts.push(`wait ${s.waitMs} ms`);
    }
    if (s.advanceMs) {
        parts.push(`run ${s.advanceMs} ms`);
    }
    return parts.join(", ") || "nothing";
}

/** The game's own words on how it is played; left empty when it was added, it is written only once its play is reached (goal-writer.ts). */
function howPlayed(game: GameDefinition): string {
    return game.goal ? `"${game.goal}" (the game's own words)` : "nobody has said yet. Tell it from the screens and from what you know of this game";
}

/**
 * Which way in, where a game offers several: the one the person asked for (online, against real people, is theirs to
 * choose: some games can only be tested so); nothing said, the one against the computer, which nobody else is in.
 */
export const MODE_RULE: string =
    "Where the game offers several modes, the words on how it is played decide: a mode they name (online, against other people, included) is the one to take. " +
    "When they name none, take the one against the computer (practice, bots, single player, offline) where there is one.";

/** Asked with every screen: a match on a server does not wait, so it is not entered with the clock frozen. */
const ONLINE_RULE: string =
    '"online": true when your step enters a match on a server (against other people, or one that runs on without this page), or when such a match is what is being played; false when not. Say it on the step that enters it, before it is entered: the game is then opened again with its clock left running.';

/** Said while the way in is looked for: the start may have gone into another mode than the one asked for. */
const OTHER_MODE: string =
    'In play, but in another mode than the one those words name: that is not the play asked for. Reply "playing": false with the step that leads out of it, or, when no step does, "restart": true and "step": null: the game is opened again from its first screen, without the steps so far.';

function stepPrompt(game: GameDefinition, steps: InputStep[], added: number, look: Look, reading: unknown, shot: string, history: string[], problem: string | undefined): string {
    return `You are getting an automated player of a browser game past everything that comes before the game is played: a title screen, a "press start", menus (new game, an episode, a level, a difficulty — take the first or the default one: "normal", not the hardest), a name or nickname to type (type "Player" when one is needed), a loading screen to wait out, a tutorial or a dialog to close, a click the game needs to take the keyboard or the mouse.

GAME: ${game.name} — ${game.url}
How it is played: ${howPlayed(game)}

${game.online ? "The game's clock runs: it is a match on a server, which goes on while you look." : "The game is opened with its clock frozen: time moves only by the steps."} Steps so far (${steps.length}, ${added} of them yours): ${steps.length ? steps.map((s: InputStep, i: number): string => `\n  ${i + 1}. ${describeStep(s)}`).join("") : "none"}
${history.length ? `What the screens were: ${history.join(" → ")}\n` : ""}${problem ? `\nYOUR LAST STEP FAILED: ${problem}\n` : ""}
NOW — Read the screenshot ./${shot} (what the page shows), and:
- the page's text: ${JSON.stringify(look.text ?? "")}
- what a click can aim at (CSS selectors that find each again): ${JSON.stringify(look.clickables ?? [])}
- the game's canvas (where "click" lands): ${JSON.stringify(look.target ?? null)}; what has the focus: ${JSON.stringify(look.focused ?? null)}
- the game's own reading (what the player will be shown): ${JSON.stringify(look.game ?? null).slice(0, MAX_READING_CHARS)}
- its score reading: ${JSON.stringify(reading ?? null)}

${MODE_RULE}

Is the game being PLAYED now — the player controls what the game is about (a character, a car, a piece, a crosshair) and the game answers the controls above? A title, a menu, an episode or difficulty select, a name entry, a loading screen, an intro, a pause screen or a "click to play" overlay is NOT play. ${OTHER_MODE}

Reply with ONLY a JSON object, no prose:
{"screen": "<what the screen is, in a few words>", "playing": true | false, "step": <the next input when not playing, else null>, "online": true | false, "why": "<one sentence>"}
${ONLINE_RULE}
A step is ONE input and the game time after it (a menu answers in a second; a loading screen wants "waitMs": 3000 and "advanceMs": 3000 — real time first, for what loads, then game time):
- keys pressed and released: {"press": ["Enter"], "advanceMs": 1000} (key names: Enter, Space, Escape, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Tab, a single letter or digit, …) — the keyboard first in a menu drawn on the canvas;
- a click on the game's canvas: {"click": {"x": 0.5, "y": 0.6}, "advanceMs": 1000} (x, y: fractions of the canvas box above, from its top left);
- a click on a page element (a button, a link, a field outside the canvas): {"clickOn": "<a selector from the list above, exactly>", "advanceMs": 1000};
- text typed into a field: {"clickOn": "<the field's selector>", "type": "Player", "press": ["Enter"], "advanceMs": 1000} (in that order: the click, the text, then the keys);
- waiting: {"waitMs": 3000, "advanceMs": 3000}.`;
}

/** The step prompt for an Android game: its screen, its views, taps where a page has selectors. */
function appStepPrompt(game: GameDefinition, steps: InputStep[], added: number, look: Look, _reading: unknown, shot: string, history: string[], problem: string | undefined): string {
    return `You are getting an automated player of an Android game past everything that comes before the game is played: a splash or title screen, a "tap to start", menus (new game, a level, a difficulty — take the first or the default one: "normal", not the hardest), a permission or consent dialog (allow what the game needs, decline what it does not: notifications, tracking), a sign-in it offers (skip it, play as a guest), a name to type (type "Player" when one is needed), a loading screen to wait out, a tutorial or an ad to close.

GAME: ${game.name} — ${game.url}
How it is played: ${howPlayed(game)}

The game is opened with its clock frozen: its time moves only by the steps. Steps so far (${steps.length}, ${added} of them yours): ${steps.length ? steps.map((s: InputStep, i: number): string => `\n  ${i + 1}. ${describeStep(s)}`).join("") : "none"}
${history.length ? `What the screens were: ${history.join(" → ")}\n` : ""}${problem ? `\nYOUR LAST STEP FAILED: ${problem}\n` : ""}
NOW — Read the screenshot ./${shot} (the phone's screen), and:
- the text of Android's own views on it (a dialog, a native menu; what the game draws itself shows only in the screenshot): ${JSON.stringify(look.text ?? "")}
- the views a tap can aim at, each with where it is (x, y: fractions of the screen from its top left): ${JSON.stringify(look.clickables ?? [])}
- what has the focus: ${JSON.stringify(look.focused ?? null)}

${MODE_RULE}

Is the game being PLAYED now — the player controls what the game is about (a character, a car, a piece) and the game answers the controls? A splash, a title, a menu, a level select, a dialog, a sign-in, a name entry, a loading screen, an intro, an ad or a "tap to play" screen is NOT play. ${OTHER_MODE}

Reply with ONLY a JSON object, no prose:
{"screen": "<what the screen is, in a few words>", "playing": true | false, "step": <the next input when not playing, else null>, "online": true | false, "why": "<one sentence>"}
${ONLINE_RULE}
A step is ONE input and the game time after it (a menu answers in a second; a loading screen wants "waitMs": 3000 and "advanceMs": 3000 — real time first, for what loads, then game time):
- a tap on the screen: {"click": {"x": 0.5, "y": 0.6}, "advanceMs": 1000} (x, y: fractions of the screen from its top left — a view's "at" above, or where the screenshot shows the button);
- a swipe (a page of a tutorial, a carousel): {"swipe": {"from": {"x": 0.8, "y": 0.5}, "to": {"x": 0.2, "y": 0.5}, "ms": 200}, "advanceMs": 1000};
- a key: {"press": ["Back"], "advanceMs": 1000} (Back closes a dialog or an ad; Enter, a single letter or digit);
- text typed into the field that has the focus: {"type": "Player", "press": ["Enter"], "advanceMs": 1000} (tap the field first, in a step of its own);
- waiting: {"waitMs": 3000, "advanceMs": 3000}.`;
}

function verifyPrompt(game: GameDefinition, steps: InputStep[], playShot: string, look: Look, shot: string, seed: number): string {
    return `You found how to get an automated player of "${game.name}" into its play: the steps below, after which ./${playShot} was the game being played.
How it is played: ${howPlayed(game)}

Steps: ${steps.map((s: InputStep, i: number): string => `\n  ${i + 1}. ${describeStep(s)}`).join("")}

They were run again on a fresh load (another seed, ${seed}), back to back, with no pause between them. Read ./${shot}: what that run reached.
- the ${androidPackageOf(game.url) !== undefined ? "screen's views'" : "page's"} text: ${JSON.stringify(look.text ?? "")}
- the game's own reading: ${JSON.stringify(look.game ?? null).slice(0, MAX_READING_CHARS)}

Is that the game being PLAYED, as in ./${playShot} (the level, the layout and what is around may differ: another seed)? A menu, a loading screen, a name entry or an overlay is not.
Reply with ONLY a JSON object: {"screen": "<what the screen is>", "playing": true | false, "why": "<one sentence>"}`;
}

export class StartFinder {
    constructor(private readonly deps: StartFinderDeps) {}

    async find(options: FindStartOptions): Promise<FoundStart> {
        const { workDir } = options;
        let game: GameDefinition = options.game;
        mkdirSync(workDir, { recursive: true });
        const log: (line: string) => void = (line: string): void => options.onLog?.(line);
        const seeds: number[] = [game.trainSeeds?.[0] ?? 101, ...(game.testSeeds ?? [1001, 2002]).slice(0, VERIFY_SEEDS)];
        const android: boolean = androidPackageOf(game.url) !== undefined;
        const request: (seed: number) => OpenRequest = (seed: number): OpenRequest => {
            const base: OpenRequest = openRequest(game, { seed, ...(options.customScript ? { customScript: options.customScript } : {}) });
            // An app has no page to read: the device reads its views instead (look).
            return base.android ? { ...base, android: { ...base.android, look: true } } : { ...base, read: lookExpression(base.read, game.clickTarget) };
        };
        const steps: InputStep[] = [...(game.start ?? [])];
        let own: number = steps.length;
        let restarted: boolean = false;
        const verifiedOn: number[] = [];
        let shotNo: number = 0;
        let browser: GameBrowser = this.deps.openBrowser();
        /** The game from a fresh load, the steps so far run back to back as a start runs. */
        const load: (seed: number) => Promise<void> = async (seed: number): Promise<void> => {
            await browser.open(request(seed));
            for (const s of inputSteps(steps)) {
                this.stopped(options.signal);
                await browser.step(s);
            }
        };
        const reload: (seed: number) => Promise<void> = async (seed: number): Promise<void> => {
            await browser.close();
            browser = this.deps.openBrowser();
            await load(seed);
        };
        try {
            options.onPhase?.("finding the way into the game");
            await load(seeds[0]);
            const history: string[] = [];
            let problem: string | undefined;
            for (let check: number = 0; ; ) {
                // A step at a time, until the trainer says the game is played.
                let playShot: string | undefined;
                let screen: string = "unknown";
                while (!playShot) {
                    this.stopped(options.signal);
                    const seen: StepResult = await browser.step({ advanceMs: 0 });
                    const shot: string = await this.shoot(browser, workDir, `start-look-${++shotNo}`);
                    const look: Look = (seen.raw ?? {}) as Look;
                    const prompt: string = (android ? appStepPrompt : stepPrompt)(game, steps, steps.length - own, look, seen.score, shot, history, problem);
                    writeFileSync(path.join(workDir, `start-prompt-${shotNo}.md`), prompt);
                    let verdict: Verdict;
                    try {
                        verdict = verdictOf(await this.deps.ask(prompt, workDir, options.signal), game);
                    } catch (err: unknown) {
                        // One more ask with what was wrong with the reply; a second wrong reply ends the search.
                        if (!(err instanceof TrainerError) || err instanceof TrainerRefusedError || problem?.startsWith("the reply")) {
                            throw err;
                        }
                        problem = `the reply ${err.message}`;
                        continue;
                    }
                    problem = undefined;
                    screen = verdict.screen;
                    history.push(screen);
                    // No longer one only where it is settled (played, or looked for anew): a loading screen on the way says little.
                    const settled: boolean = verdict.playing || verdict.restart === true;
                    const online: boolean = verdict.online === true || (game.online === true && !(settled && verdict.online === false));
                    if (online !== (game.online === true)) {
                        const { online: _was, ...rest } = game;
                        game = online ? { ...rest, online: true } : rest;
                        if (online && !verdict.playing && !verdict.restart) {
                            // Said on the step that enters it: the same screen once more, the clock running, then the step.
                            log(`  ${screen}: the way in leads to a match on a server, opened again with the clock running`);
                            await reload(seeds[0]);
                            history.pop();
                            continue;
                        }
                    }
                    if (verdict.playing) {
                        log(`  the trainer says the game is played: ${screen}${verdict.why ? ` (${verdict.why})` : ""}`);
                        playShot = shot;
                        break;
                    }
                    if (verdict.restart) {
                        if (restarted) {
                            throw new TrainerError(`no way into the mode the game's words ask for: twice the steps led to "${screen}". Set its start by hand`);
                        }
                        restarted = true;
                        log(`  ${screen}: not the mode asked for${verdict.why ? ` (${verdict.why})` : ""}, looking for the way in from the first screen`);
                        // What the start waits for before its first input (the page's loading) is kept.
                        const first: number = steps.findIndex((s: InputStep): boolean => Object.keys(s).some((k: string): boolean => k !== "waitMs" && k !== "advanceMs"));
                        steps.splice(first < 0 ? 0 : first);
                        own = steps.length;
                        history.length = 0;
                        await reload(seeds[0]);
                        continue;
                    }
                    if (steps.length - own >= MAX_START_STEPS) {
                        throw new TrainerError(`no way into the game's play in ${MAX_START_STEPS} steps: the screen is still "${screen}" — set its start by hand`);
                    }
                    const step: InputStep = verdict.step as InputStep;
                    try {
                        for (const s of inputSteps([step])) {
                            await browser.step(s);
                        }
                    } catch (err: unknown) {
                        problem = `${describeStep(step)}: ${err instanceof Error ? err.message : String(err)}`;
                        log(`  ${screen}: ${describeStep(step)} — failed (${problem})`);
                        continue;
                    }
                    steps.push(step);
                    log(`  ${screen}: ${describeStep(step)}${verdict.why ? ` — ${verdict.why}` : ""}`);
                }
                // The steps once more, on a fresh load, back to back as a start runs.
                if (check >= VERIFY_SEEDS) {
                    throw new TrainerError(`the steps reach play only with the trainer's pauses between them, not run as a start (checked on ${VERIFY_SEEDS} fresh loads)`);
                }
                const seed: number = seeds[1 + check++];
                options.onPhase?.(`checking the way into the game on a fresh load (seed ${seed})`);
                await reload(seed);
                const seen: StepResult = await browser.step({ advanceMs: 0 });
                const shot: string = await this.shoot(browser, workDir, `start-check-${seed}`);
                const prompt: string = verifyPrompt(game, steps, playShot, (seen.raw ?? {}) as Look, shot, seed);
                writeFileSync(path.join(workDir, `start-check-${seed}.md`), prompt);
                const verdict: Verdict = verdictOf(await this.deps.ask(prompt, workDir, options.signal), game, false);
                if (verdict.playing) {
                    verifiedOn.push(seed);
                    log(`  checked on a fresh load (seed ${seed}): ${verdict.screen}`);
                    return { start: steps, added: steps.length - own, verifiedOn, screen, ...(game.online ? { online: true } : {}) };
                }
                // Not reached run back to back: gone on from where this load stands, then checked on the next seed.
                log(`  on a fresh load (seed ${seed}) the steps stop at: ${verdict.screen} — going on from there`);
                history.push(`(a fresh load stopped at) ${verdict.screen}`);
            }
        } finally {
            await browser.close();
        }
    }

    private stopped(signal: AbortSignal | undefined): void {
        if (signal?.aborted) {
            throw new Error("stopped");
        }
    }

    /** A screenshot in the work directory, named for the trainer (its Read reaches that directory only). */
    private async shoot(browser: GameBrowser, workDir: string, name: string): Promise<string> {
        const file: string | undefined = await browser.screenshot(workDir, name).catch((): undefined => undefined);
        return file ? path.basename(file) : "(no screenshot)";
    }
}
