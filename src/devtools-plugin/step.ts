/**
 * `game_step`: one move of the game — the input, then game time run on the
 * frozen clock, then what the page shows (the adapter's raw input) and what
 * the game's own state says (the score, for measuring). One call per move: a
 * decision costs one round trip here.
 *
 * Input is generic: keys listed in `hold` are held (a key held again stays
 * down — a release and re-press between moves cuts a jump short), keys not
 * listed are released; `press` taps keys; `click` clicks the game's centre (or a
 * point); `clickOn` clicks a page element by its selector (a menu's button outside the canvas); `type` types
 * text a key at a time (a name); `look` moves the mouse by so much (the turn of a game that locks it); `pointer` holds the mouse button down there until a step lets it go.
 */

import { ClickPoint, GameTool, LookMove, MAX_TYPED_CHARS, PAGE_NAMESPACE, StepRequest, StepResult, SwipePath } from "../devtools/protocol";
import { pluginApi } from "./api";
import type { BrowserToolSessionContext, Tool, ToolInput, ToolInputSchema, ToolOutput, ToolOutputSchema } from "./host";
import { gameFrame } from "./game-frame";
import { GamePageState, pageState } from "./state";
import { runGameTime } from "./time";
import type { Frame, Locator, Page } from "playwright-core";

const MAX_ADVANCE_MS: number = 60_000;
/** How long a step's `settle` waits for what the page is still loading. */
const SETTLE_MS: number = 3_000;
const MAX_WAIT_MS: number = 30_000;
const CLICK_TIMEOUT_MS: number = 5_000;
/**
 * How long a click waits for a page element that is not shown yet (real time): a page's own loading screen takes as long as
 * its host and this machine do, never the same, and a start's fixed waits were sometimes too short (a tuned version was
 * lost to it, 2026-12-31).
 */
const SHOWN_WAIT_MS: number = 15_000;
/** Between two looks for it: the game time a frozen page runs (its loading screen ends on its own frames), and real time for what it loads. */
const SHOWN_GAME_MS: number = 96;
const SHOWN_POLL_MS: number = 50;
/** How long a step waits at most for its inputs to reach the page (real time, polled). */
const INPUT_ARRIVAL_MS: number = 5_000;
/** How long a mouse move is waited for (real time, polled): one the page never gets (no mouse over it) holds nothing up. */
const MOVE_ARRIVAL_MS: number = 250;
/** The furthest a step turns, each way (pixels). */
const MAX_LOOK_PX: number = 2_000;
/** How near the game's edge the mouse goes as it turns (a share of its size): past it, the move is another document's. */
const LOOK_MARGIN: number = 0.1;
/** Keys a page expression may name to hold: a menu needs a few, not a script's worth. */
const MAX_KEYS_FROM: number = 8;
const INPUT_POLL_MS: number = 2;

/** The errors a step reports for the part of its reading that failed: the raw input's, the score's. */
export type PartErrors = Pick<StepResult, "readError" | "scoreError">;

/** One part of observeExpression: `expression` read into `out[key]`, what it throws into `out[errorKey]`. */
function _observePart(key: string, errorKey: keyof PartErrors, expression: string | undefined): string {
    return expression ? `try { out.${key} = (${expression}\n); } catch (e) { out.${errorKey} = String((e && e.message) || e).slice(0, 300); }` : "";
}

/**
 * One page expression that reads the raw input, the score and the clock
 * together: a single round trip, and each part's failure its own. Each
 * expression ends on a line of its own, so one that ends in a `//` comment
 * comments out nothing after it. (`holdFrom` is not spliced: Playwright
 * evaluates it as a script of its own.)
 */
export function observeExpression(read: string | undefined, score: string | undefined): string {
    return `(() => { const out = {}; ${_observePart("raw", "readError", read)} ${_observePart("score", "scoreError", score)} out.clockMs = Date.now(); return out; })()`;
}

/** A part's syntax error ("SyntaxError: …"), or undefined when it compiles here (or cannot be checked here). */
function _syntaxError(part: string): string | undefined {
    if (!part) {
        return undefined;
    }
    try {
        // Compiled, never called: nothing of the page's expression runs in this process.
        new Function(`const out = {}; ${part}`);
        return undefined;
    } catch (err: unknown) {
        return err instanceof SyntaxError ? `SyntaxError: ${err.message}`.slice(0, 300) : undefined;
    }
}

/**
 * `read` and `score` that do not compile (statements, not an expression), each its own part's error: spliced into
 * observeExpression, one would have the page refuse the whole expression — the other part, the clock, and the step
 * with them. Checked here, the part as it would be spliced, in a function body. Only a syntax error counts: anything
 * else (a process that refuses code from strings) checks nothing, and the part goes in as before.
 */
export function syntaxErrors(read: string | undefined, score: string | undefined): PartErrors {
    const errors: PartErrors = {};
    const readError: string | undefined = _syntaxError(_observePart("raw", "readError", read));
    const scoreError: string | undefined = _syntaxError(_observePart("score", "scoreError", score));
    if (readError !== undefined) {
        errors.readError = readError;
    }
    if (scoreError !== undefined) {
        errors.scoreError = scoreError;
    }
    return errors;
}

/** Whether the page compiles an expression: inside a function it never calls, so nothing of it runs. */
async function _compilesInPage(page: Frame, expression: string): Promise<boolean> {
    return page.evaluate(`(() => { () => ${expression}; return true; })()`).then(
        (): boolean => true,
        (): boolean => false
    );
}

/**
 * Reads the raw input, the score and the clock in one round trip (observeExpression), a part that does not compile left
 * out and reported as its error (syntaxErrors). What this process's engine refuses the page's may take — it can be newer
 * (a regular expression's `(?i:…)` modifiers): such a part is compiled in the page first, and read after all when it
 * compiles there.
 */
async function _observe(page: Frame, read: string | undefined, score: string | undefined): Promise<StepResult> {
    const refused: PartErrors = syntaxErrors(read, score);
    if (refused.readError !== undefined && (await _compilesInPage(page, observeExpression(read, undefined)))) {
        delete refused.readError;
    }
    if (refused.scoreError !== undefined && (await _compilesInPage(page, observeExpression(undefined, score)))) {
        delete refused.scoreError;
    }
    const expression: string = observeExpression(refused.readError === undefined ? read : undefined, refused.scoreError === undefined ? score : undefined);
    return { ...((await page.evaluate(expression)) as StepResult), ...refused };
}

/**
 * What the game's clicks land on: the click target, or, in a frame that does not have it, the frame's largest canvas: a
 * game added from the page around it was saved with what that page showed before the game was there.
 */
async function _clickTarget(frame: Frame, page: Page, selector: string): Promise<Locator> {
    const wanted: Locator = frame.locator(selector).first();
    if (frame === page.mainFrame() || (selector !== "canvas" && (await wanted.count().catch((): number => 0)) > 0)) {
        return wanted;
    }
    const largest: number = await frame
        .locator("canvas")
        .evaluateAll((all: Element[]): number => {
            const areas: number[] = all.map((c: Element): number => c.getBoundingClientRect().width * c.getBoundingClientRect().height);
            return areas.indexOf(Math.max(...areas));
        })
        .catch((): number => -1);
    return largest >= 0 ? frame.locator("canvas").nth(largest) : frame.locator("body");
}

/**
 * A point of the click target (its centre, or fractions of its box) in page coordinates. The box is measured once per
 * document, told by its input counter's id (page/inputs.ts): a game that goes on to another page (its menu's, then its
 * play page's, the target elsewhere) has it measured again there — until 2026-09-30 once per `game_open`, and 3 clicks on
 * the play page's canvas all missed. A document the id cannot be read in (navigating) has it measured every time.
 */
async function _pagePoint(context: BrowserToolSessionContext, state: GamePageState, where: true | ClickPoint): Promise<{ x: number; y: number }> {
    const frame: Frame = await gameFrame(context.page, state);
    const doc: string | undefined = (await inputCount(context.page, state))?.doc;
    if (!state.clickBox || doc === undefined || doc !== state.clickBoxDoc) {
        const box: { x: number; y: number; width: number; height: number } | null = await (await _clickTarget(frame, context.page, state.clickTarget)).boundingBox({ timeout: CLICK_TIMEOUT_MS });
        if (!box) {
            throw new Error(`nothing to click: ${state.clickTarget} is not on the page`);
        }
        state.clickBox = box;
        state.clickBoxDoc = doc;
    }
    const at: ClickPoint = where === true ? { x: 0.5, y: 0.5 } : where;
    return { x: state.clickBox.x + at.x * state.clickBox.width, y: state.clickBox.y + at.y * state.clickBox.height };
}

/** Whether the game has locked the mouse: it is turned by how far the mouse moves then, and every click is where it is. */
async function _mouseLocked(frame: Frame): Promise<boolean> {
    return (await frame.evaluate((): boolean => document.pointerLockElement !== null).catch((): boolean => false)) === true;
}

/** Moves the mouse and waits until the game's document has had the move; `unseen`: the game itself is not told of it. */
async function _moveMouse(page: Page, frame: Frame, state: GamePageState, to: { x: number; y: number }, unseen: boolean): Promise<void> {
    const before: number = await frame
        .evaluate(([ns, skip]: [string, boolean]): number => {
            const own: any = (window as any)[ns];
            if (!own) {
                return -1;
            }
            own.skipMove = skip;
            return Number(own.moves);
        }, [PAGE_NAMESPACE, unseen] as [string, boolean])
        .catch((): number => -1);
    await page.mouse.move(to.x, to.y);
    state.mouse = to;
    const until: number = Date.now() + MOVE_ARRIVAL_MS;
    while (before >= 0) {
        const late: boolean = Date.now() >= until;
        const moves: number = await frame
            .evaluate(([ns, done]: [string, boolean]): number => {
                const own: any = (window as any)[ns];
                if (done) {
                    // It never came: a later move, the game's, must not be kept from it.
                    own.skipMove = false;
                }
                return Number(own.moves);
            }, [PAGE_NAMESPACE, late] as [string, boolean])
            .catch((): number => before + 1);
        if (late || moves > before) {
            return;
        }
        await new Promise((resolve: (v: unknown) => void): unknown => setTimeout(resolve, INPUT_POLL_MS));
    }
}

/**
 * Moves the mouse by `by`. Locked, the game is turned by all of it, however far: where the mouse would leave the game it is
 * first put back to its middle, unseen, as a browser keeps a locked mouse in place. Not locked, it goes as far as the game does.
 */
async function _look(context: BrowserToolSessionContext, state: GamePageState, by: LookMove): Promise<void> {
    const page: Page = context.page;
    const frame: Frame = await gameFrame(page, state);
    const low: { x: number; y: number } = await _pagePoint(context, state, { x: LOOK_MARGIN, y: LOOK_MARGIN });
    const high: { x: number; y: number } = await _pagePoint(context, state, { x: 1 - LOOK_MARGIN, y: 1 - LOOK_MARGIN });
    const middle: { x: number; y: number } = { x: Math.round((low.x + high.x) / 2), y: Math.round((low.y + high.y) / 2) };
    const inside: (v: number, axis: "x" | "y") => number = (v: number, axis: "x" | "y"): number => Math.max(low[axis], Math.min(high[axis], v));
    if (!(await _mouseLocked(frame))) {
        const at: { x: number; y: number } = state.mouse ?? middle;
        await _moveMouse(page, frame, state, { x: inside(at.x + by.x, "x"), y: inside(at.y + by.y, "y") }, false);
        return;
    }
    const left: LookMove = { ...by };
    while (left.x || left.y) {
        const at: { x: number; y: number } | undefined = state.mouse;
        const fits: boolean = at !== undefined && inside(at.x, "x") === at.x && inside(at.y, "y") === at.y && inside(at.x + left.x, "x") === at.x + left.x && inside(at.y + left.y, "y") === at.y + left.y;
        if (!fits) {
            await _moveMouse(page, frame, state, middle, true);
        }
        const from: { x: number; y: number } = state.mouse ?? middle;
        const to: { x: number; y: number } = { x: Math.trunc(inside(from.x + left.x, "x") - from.x), y: Math.trunc(inside(from.y + left.y, "y") - from.y) };
        if (!to.x && !to.y) {
            // A game too small to turn in.
            return;
        }
        await _moveMouse(page, frame, state, { x: from.x + to.x, y: from.y + to.y }, false);
        left.x -= to.x;
        left.y -= to.y;
    }
}

/** Where a click lands: the point asked for, or, the mouse locked, where it is: to go there would turn the game first. */
async function _clickPoint(context: BrowserToolSessionContext, state: GamePageState, where: true | ClickPoint): Promise<{ x: number; y: number }> {
    if (state.mouse && (await _mouseLocked(await gameFrame(context.page, state)))) {
        return state.mouse;
    }
    return _pagePoint(context, state, where);
}

/** The keys a page expression names (a key name, a list of them, or nothing); an expression that throws names none. */
async function _keysFrom(page: Frame, expression: string): Promise<string[]> {
    const named: unknown = await page.evaluate(expression).catch((): undefined => undefined);
    const keys: unknown[] = Array.isArray(named) ? named : [named];
    return keys.filter((k: unknown): k is string => typeof k === "string" && k.length > 0).slice(0, MAX_KEYS_FROM);
}

/** The text a page expression gives, as `type` takes it (printable ASCII, MAX_TYPED_CHARS at most); else none. */
async function _textFrom(page: Frame, expression: string): Promise<string | undefined> {
    const text: unknown = await page.evaluate(expression).catch((): undefined => undefined);
    return typeof text === "string" && text.length > 0 && text.length <= MAX_TYPED_CHARS && /^[\x20-\x7e]+$/.test(text) ? text : undefined;
}

/**
 * What the page's input counter says (page/inputs.ts): the document it counts in and the inputs it received there; undefined
 * without one. A game in a frame: both documents' together: an input goes to the one or the other (a click to what it
 * lands on, a key to what has the focus), never to both.
 */
export async function inputCount(page: Page, state: GamePageState): Promise<{ doc: string; received: number } | undefined> {
    const own: { doc: string; received: number } | undefined = await _inputCountIn(page.mainFrame());
    const frame: Frame = await gameFrame(page, state);
    const inner: { doc: string; received: number } | undefined = frame === page.mainFrame() ? undefined : await _inputCountIn(frame);
    return own && inner ? { doc: `${own.doc}+${inner.doc}`, received: own.received + inner.received } : (own ?? inner);
}

async function _inputCountIn(frame: Frame): Promise<{ doc: string; received: number } | undefined> {
    const read: unknown = await frame
        .evaluate(`(() => { const ns = window.${PAGE_NAMESPACE}; return ns && typeof ns.inputs === "number" ? [String(ns.inputsDoc), ns.inputs] : null; })()`)
        .catch((): undefined => undefined);
    return Array.isArray(read) ? { doc: String(read[0]), received: Number(read[1]) } : undefined;
}

/**
 * Waits until the page has received the inputs sent to it (page/inputs.ts), this step's `sent` last, for at most
 * INPUT_ARRIVAL_MS; a page without the counter is not waited for. Another document (one the page loaded itself)
 * counts from its start: only this step's inputs are waited for there. Then the page's own count is where the next
 * step counts from: what has not arrived in time (a page that swallowed an input) is not waited for again.
 */
async function _inputsArrived(page: Page, state: GamePageState, sent: number): Promise<void> {
    const deadline: number = Date.now() + INPUT_ARRIVAL_MS;
    for (;;) {
        const count: { doc: string; received: number } | undefined = await inputCount(page, state);
        if (!count) {
            return;
        }
        if (count.doc !== state.inputsDoc) {
            state.inputsDoc = count.doc;
            state.inputsSent = sent;
        }
        if (count.received >= state.inputsSent || Date.now() >= deadline) {
            state.inputsSent = count.received;
            return;
        }
        await new Promise((resolve: (v: unknown) => void): unknown => setTimeout(resolve, INPUT_POLL_MS));
    }
}

/** A swipe's shape: from a point to another (fractions of the click target), over ms. */
function swipeSchema(z: typeof import("zod").z): ReturnType<typeof z.object> {
    const point: ReturnType<typeof z.object> = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
    return z.object({ from: point, to: point, ms: z.number().int().min(10).max(2_000).optional() });
}

interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * Where a page element is, waited for while the page does not show it yet; no box when it never did. `pageError`: the first
 * error the page's own code threw in the game time that ran meanwhile. A selector that cannot be looked for (not written as
 * one) is an error at once, where it would be waited for: no wait makes it right.
 */
async function _shownBox(page: Page, state: GamePageState, selector: string, waits: boolean): Promise<{ box?: Box; pageError?: string }> {
    const until: number = Date.now() + SHOWN_WAIT_MS;
    let pageError: string | undefined;
    for (;;) {
        const frame: Frame = await gameFrame(page, state);
        // The game's own document first, then the page's around it (a site's "Play" is there, its game's menu in the frame).
        for (const place of frame === page.mainFrame() ? [frame] : [frame, page.mainFrame()]) {
            // Its box, not Playwright's click: that waits for the element to be still and stable, and nothing moves on the frozen clock.
            const found: Locator = place.locator(selector).first();
            // It throws for what no wait changes (a selector it cannot parse); a page on its way to another document is "not shown".
            const shown: boolean = await found.isVisible().catch((err: unknown): boolean => {
                if (waits && !place.isDetached()) {
                    throw new Error(`nothing to click: ${selector} cannot be looked for (${(err instanceof Error ? err.message : String(err)).split("\n")[0]})`);
                }
                return false;
            });
            const box: Box | null = shown ? await found.boundingBox({ timeout: CLICK_TIMEOUT_MS }).catch((): null => null) : null;
            if (box && box.width > 0 && box.height > 0) {
                return { box, ...(pageError ? { pageError } : {}) };
            }
        }
        if (!waits || Date.now() >= until || page.isClosed()) {
            return pageError ? { pageError } : {};
        }
        if (state.frozen) {
            const thrown: string | undefined = await runGameTime(page, SHOWN_GAME_MS, state.animationClock === true);
            pageError ??= thrown;
        }
        await page.waitForTimeout(SHOWN_POLL_MS);
    }
}

export class StepGame implements Tool {
    name(): string {
        return GameTool.STEP;
    }

    description(): string {
        return "One move of a game opened with <game_open>: hold / press keys or click, run game time on the frozen clock, then read the raw input and the score.";
    }

    inputSchema(): ToolInputSchema {
        const z: typeof import("zod").z = pluginApi().z;
        return {
            hold: z.array(z.string()).optional().describe("Keys held from now on; others held are released."),
            press: z.array(z.string()).optional().describe("Keys pressed and released now."),
            holdFrom: z
                .string()
                .optional()
                .describe("A page expression naming keys held from now on, as hold (with hold, both): a key name, a list, or nothing (null) for none."),
            click: z
                .union([z.boolean(), z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })])
                .optional()
                .describe("Click the game once: its centre, or a point as fractions of its width and height."),
            clickOn: z.string().min(1).optional().describe("Click the centre of the first element this CSS selector finds (a page element, not the game's canvas)."),
            ifShown: z.boolean().optional().describe("With clickOn: an element that is not shown is no error, nothing is clicked."),
            type: z
                .string()
                .min(1)
                .max(MAX_TYPED_CHARS)
                .regex(/^[\x20-\x7e]+$/)
                .optional()
                .describe("Text typed into what has the focus, a key at a time (printable ASCII)."),
            typeFrom: z
                .string()
                .optional()
                .describe("A page expression giving text typed after type, as type types it (window.__ibgamer.seed is the game's seed); anything but such text types nothing."),
            pointer: z
                .union([z.boolean(), z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }), z.array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })).min(1)])
                .optional()
                .describe("Hold the mouse button down from now on (at the centre or a point; of several points, the first); false lets it go."),
            swipe: z
                .union([swipeSchema(z), z.array(swipeSchema(z)).min(1)])
                .optional()
                .describe("Draw the mouse from one point to another, button down (of several swipes, the first): a swipe or a drag, after the click."),
            look: z
                .object({ x: z.number().int().min(-MAX_LOOK_PX).max(MAX_LOOK_PX), y: z.number().int().min(-MAX_LOOK_PX).max(MAX_LOOK_PX) })
                .optional()
                .describe("Move the mouse by this many pixels (right and down positive), before any click: turns a game that has locked the mouse."),
            // Whole milliseconds: the clock runs a fraction up to the next one, and a later document's replay would not.
            advanceMs: z.number().int().min(0).max(MAX_ADVANCE_MS).default(0).describe("Game time to run after the input (whole ms)."),
            waitMs: z.number().int().min(0).max(MAX_WAIT_MS).default(0).describe("Real time to wait after the input, before advanceMs (whole ms)."),
            settle: z.boolean().optional().describe("Then wait (real time, a few seconds at most) for what the page is still loading, for a picture of it."),
            observe: z.boolean().default(true).describe("Read the raw input and the score after."),
        };
    }

    outputSchema(): ToolOutputSchema {
        const z: typeof import("zod").z = pluginApi().z;
        return {
            raw: z.unknown().optional(),
            score: z.record(z.unknown()).optional(),
            clockMs: z.number().optional(),
            readError: z.string().optional(),
            scoreError: z.string().optional(),
            pageError: z.string().optional(),
        };
    }

    async handle(context: BrowserToolSessionContext, input: ToolInput): Promise<ToolOutput> {
        const args: StepRequest = input as StepRequest;
        const page: BrowserToolSessionContext["page"] = context.page;
        const state: GamePageState = pageState(context);
        const sentBefore: number = state.inputsSent;
        const named: string[] | undefined = args.holdFrom ? await _keysFrom(await gameFrame(page, state), args.holdFrom) : undefined;
        const hold: string[] | undefined = named ? [...(args.hold ?? []), ...named] : args.hold;
        if (hold) {
            const wanted: Set<string> = new Set(hold);
            for (const key of [...state.held]) {
                if (!wanted.has(key)) {
                    state.held.delete(key);
                    await page.keyboard.up(key);
                    state.inputsSent++;
                }
            }
            for (const key of wanted) {
                if (!state.held.has(key)) {
                    await page.keyboard.down(key);
                    state.held.add(key);
                    state.inputsSent++;
                }
            }
        }
        if (args.look && (args.look.x || args.look.y)) {
            await _look(context, state, args.look);
        }
        const { box, pageError: waitError }: { box?: Box; pageError?: string } = args.clickOn ? await _shownBox(page, state, args.clickOn, !args.ifShown) : {};
        if (args.clickOn && !box && !args.ifShown) {
            // The page's own error may be why it never came.
            throw new Error(`nothing to click: ${args.clickOn} is not shown on the page${waitError ? ` (its own code threw: ${waitError})` : ""}`);
        }
        if (box) {
            state.mouse = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            await page.mouse.click(state.mouse.x, state.mouse.y);
            state.inputsSent += 2;
        }
        if (args.type) {
            // A key down and up each (what the input counter waits for; printable ASCII only, the schema: a key for every
            // character) — before `press`, so a step can type a name and press Enter.
            await page.keyboard.type(args.type);
            state.inputsSent += 2 * args.type.length;
        }
        const typed: string | undefined = args.typeFrom ? await _textFrom(await gameFrame(page, state), args.typeFrom) : undefined;
        if (typed) {
            await page.keyboard.type(typed);
            state.inputsSent += 2 * typed.length;
        }
        for (const key of args.press ?? []) {
            await page.keyboard.press(key);
            state.inputsSent += 2;
        }
        if (args.swipe) {
            // A page has one mouse: the first path, drawn in steps — its moves reach the page at once, with no game time
            // between them (an Android game's swipe runs on its clock instead).
            const path: SwipePath = Array.isArray(args.swipe) ? args.swipe[0] : args.swipe;
            const from: { x: number; y: number } = await _pagePoint(context, state, path.from);
            const to: { x: number; y: number } = await _pagePoint(context, state, path.to);
            await page.mouse.move(from.x, from.y);
            await page.mouse.down();
            await page.mouse.move(to.x, to.y, { steps: Math.max(2, Math.round((path.ms ?? 150) / 16)) });
            await page.mouse.up();
            state.mouse = to;
            state.inputsSent += 2;
        }
        if (args.pointer !== undefined) {
            if (args.pointer) {
                const at: { x: number; y: number } = await _clickPoint(context, state, Array.isArray(args.pointer) ? args.pointer[0] : args.pointer);
                await page.mouse.move(at.x, at.y);
                state.mouse = at;
                if (!state.pointerDown) {
                    await page.mouse.down();
                    state.pointerDown = true;
                    state.inputsSent++;
                }
            } else if (state.pointerDown) {
                state.pointerDown = false;
                await page.mouse.up();
                state.inputsSent++;
            }
        }
        if (args.click) {
            const at: { x: number; y: number } = await _clickPoint(context, state, args.click);
            state.mouse = at;
            await page.mouse.click(at.x, at.y);
            state.inputsSent += 2;
        }
        if (state.inputsSent > sentBefore) {
            // Every input reaches the page before its game time runs (the browser delivers input on its own thread).
            await _inputsArrived(page, state, state.inputsSent - sentBefore);
        }
        // Real time first, the clock still frozen: what the input started in real time (a CSS animation) ends
        // at the same game time in every run; then game time.
        if (args.waitMs) {
            await page.waitForTimeout(args.waitMs);
        }
        // The page's own error in a callback game time ran is reported, not thrown: the clock ran on, as the page's would.
        // A clock that was not frozen runs by itself: its game time is waited for.
        let stepError: string | undefined;
        if (args.advanceMs && state.frozen === false) {
            await page.waitForTimeout(args.advanceMs);
        } else if (args.advanceMs) {
            stepError = await runGameTime(page, args.advanceMs, state.animationClock === true);
        }
        const pageError: string | undefined = waitError ?? stepError;
        const errors: Pick<StepResult, "pageError"> = pageError ? { pageError } : {};
        if (args.settle) {
            await state.loads?.quiet(Date.now() + SETTLE_MS);
        }
        if (args.observe === false) {
            return { ...errors };
        }
        const result: StepResult = await _observe(await gameFrame(page, state), state.read, state.score);
        return { ...result, ...errors };
    }
}
