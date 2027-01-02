/**
 * Checks what a library file holds before it is used: a game or a profile
 * comes from the library on disk, an import or the tuner, and a wrong shape
 * should fail here, naming the field, not three calls into a game.
 */

import { ACTIVITY_NAME } from "../device/adb";
import { ANDROID_APP_SCHEME, androidPackageOf, MAX_TYPED_CHARS, SwipePath, TYPED_TEXT, Viewport } from "../devtools/protocol";
import { EngineKind } from "../engine/types";
import {
    AndroidApp,
    DecideOn,
    GAME_ID_PATTERN,
    GameAction,
    GameDefinition,
    GamePerception,
    InputStep,
    Perception,
    PlanConfig,
    PlayConfig,
    Profile,
    ProfileResults,
    RegressionTest,
} from "./types";

export class InvalidDefinitionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InvalidDefinitionError";
    }
}

const MAX_TICK_MS: number = 5_000;
const MIN_TICK_MS: number = 10;
/** A pixel grid's cells across (and at most down): coarser sees nothing, finer is a state no model reads. */
const MIN_PIXEL_GRID_WIDTH: number = 8;
const MIN_PIXEL_GRID_HEIGHT: number = 4;
const MAX_PIXEL_GRID: number = 160;
const MAX_PLAN_SLOTS: number = 16;
const MAX_PLAN_SLOT_MS: number = 1_000;
/** A live config's lag floor: past a second the game is played on a stale frame whatever the engine does. */
const MAX_CONFIG_LAG_MS: number = 1_000;
const MAX_PAGE_STYLE: number = 20_000;
/**
 * The real time a start or resume step waits (the UI's "loading time" at most): `game_step` waits 30 s at
 * most, and a game played in real time waits a step's advance too.
 */
const MAX_WAIT_MS: number = 20_000;
/** The games one play is: a game's budget, the UI's and the CLI's most. */
export const MAX_EPISODES: number = 50;

function fail(where: string, message: string): never {
    throw new InvalidDefinitionError(`${where}: ${message}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** CSS for a game's page: text, and a page's worth at most. */
function pageStyleOf(value: unknown, where: string): string {
    const css: string = str(value, where) as string;
    if (css.length > MAX_PAGE_STYLE) {
        fail(where, `must be at most ${MAX_PAGE_STYLE} characters`);
    }
    return css;
}

function str(value: unknown, where: string, optional: boolean = false): string | undefined {
    if (value === undefined && optional) {
        return undefined;
    }
    if (typeof value !== "string" || value.trim() === "") {
        fail(where, "must be a non-empty string");
    }
    return value;
}

function num(value: unknown, where: string, min: number, max: number, optional: boolean = false): number | undefined {
    if (value === undefined && optional) {
        return undefined;
    }
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
        fail(where, `must be a number in [${min}, ${max}]`);
    }
    return value;
}

/**
 * Whole milliseconds of game time: the frozen clock runs a step to the next whole ms but replays the
 * fraction to every later page, which then starts off its frame (and `game_step` refuses a fraction).
 */
function wholeMs(value: unknown, where: string, min: number, max: number, optional: boolean = false): number | undefined {
    const ms: number | undefined = num(value, where, min, max, optional);
    if (ms !== undefined && !Number.isInteger(ms)) {
        fail(where, "must be a whole number of milliseconds");
    }
    return ms;
}

function finite(value: unknown, where: string): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        fail(where, "must be a number");
    }
    return value;
}

/** Scores (any numbers), or seeds (non-negative integers). */
function numberList(value: unknown, where: string, seeds: boolean = false): number[] {
    const fits: (v: unknown) => boolean = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && (!seeds || (Number.isInteger(v) && v >= 0));
    if (!Array.isArray(value) || !value.every(fits)) {
        fail(where, seeds ? "must be a list of non-negative integers" : "must be a list of numbers");
    }
    return value as number[];
}

function strings(value: unknown, where: string): string[] | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value) || !value.every((v: unknown): boolean => typeof v === "string" && v !== "")) {
        fail(where, "must be a list of non-empty strings");
    }
    return value as string[];
}

/** Whole CSS pixels, as `game_open` takes a viewport: a fraction would pass here and fail every open. */
function pixels(value: unknown, where: string): number {
    const n: number = num(value, where, 100, 4000) as number;
    if (!Number.isInteger(n)) {
        fail(where, "must be a whole number of pixels");
    }
    return n;
}

function viewport(value: unknown, where: string): Viewport | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!isObject(value)) {
        fail(where, "must be { width, height }");
    }
    return {
        width: pixels(value.width, `${where}.width`),
        height: pixels(value.height, `${where}.height`),
    };
}

function perception(value: unknown, where: string): GamePerception {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const adapter: unknown = value.adapter;
    if (!Object.values(Perception).includes(adapter as Perception)) {
        fail(`${where}.adapter`, `must be one of ${Object.values(Perception).join(", ")}`);
    }
    const out: GamePerception = { adapter: adapter as Perception };
    if (value.maps !== undefined) {
        out.maps = Boolean(value.maps);
    }
    if ((adapter === Perception.PHASER || adapter === Perception.PIXI || adapter === Perception.COCOS || adapter === Perception.THREE) && value.read !== undefined) {
        out.read = str(value.read, `${where}.read`);
        out.format = str(value.format, `${where}.format`);
    }
    if (adapter === Perception.CUSTOM) {
        out.script = str(value.script, `${where}.script`, true);
        out.read = str(value.read, `${where}.read`);
        out.format = str(value.format, `${where}.format`, true);
        if (out.script && !/^[\w.-]+\.js$/.test(out.script)) {
            fail(`${where}.script`, "must be a .js file name in the game's directory");
        }
    }
    if (adapter === Perception.PIXELS && value.grid !== undefined) {
        if (!isObject(value.grid)) {
            fail(`${where}.grid`, "must be { width, height? }");
        }
        const height: number | undefined = num(value.grid.height, `${where}.grid.height`, MIN_PIXEL_GRID_HEIGHT, MAX_PIXEL_GRID, true);
        out.grid = { width: num(value.grid.width, `${where}.grid.width`, MIN_PIXEL_GRID_WIDTH, MAX_PIXEL_GRID) as number, ...(height !== undefined ? { height } : {}) };
    }
    return out;
}

/** A click: true (the centre), or { x, y } as fractions of the game's width and height. */
function clickOf(value: unknown, where: string): boolean | { x: number; y: number } | undefined {
    if (value === undefined || value === false) {
        return undefined;
    }
    if (value === true) {
        return true;
    }
    if (isObject(value)) {
        return { x: num(value.x, `${where}.x`, 0, 1) as number, y: num(value.y, `${where}.y`, 0, 1) as number };
    }
    fail(where, "must be true or { x, y } (fractions of the game's width and height)");
}

/** A point as fractions of the game's width and height. */
function pointOf(value: unknown, where: string): { x: number; y: number } {
    if (!isObject(value)) {
        fail(where, "must be { x, y } (fractions of the game's width and height)");
    }
    return { x: num(value.x, `${where}.x`, 0, 1) as number, y: num(value.y, `${where}.y`, 0, 1) as number };
}

/** The furthest an action moves the mouse at one decision (src/play/look.ts keeps a state field to it too). */
const MAX_LOOK_PX: number = 2_000;
/** The most fingers a gesture or a hold takes. */
const MAX_FINGERS: number = 5;

/** A swipe, or several at once (as many fingers): from, to, and its time (10 ms to 2 s, default 150). */
function swipeOf(value: unknown, where: string): SwipePath | SwipePath[] | undefined {
    if (value === undefined) {
        return undefined;
    }
    const one: (v: unknown, at: string) => SwipePath = (v: unknown, at: string): SwipePath => {
        if (!isObject(v)) {
            fail(at, "must be { from: { x, y }, to: { x, y }, ms? }");
        }
        const ms: number | undefined = v.ms !== undefined ? (num(v.ms, `${at}.ms`, 10, 2_000) as number) : undefined;
        return { from: pointOf(v.from, `${at}.from`), to: pointOf(v.to, `${at}.to`), ...(ms !== undefined ? { ms: Math.round(ms) } : {}) };
    };
    if (Array.isArray(value)) {
        if (value.length === 0 || value.length > MAX_FINGERS) {
            fail(where, `must be 1 to ${MAX_FINGERS} swipes (one a finger)`);
        }
        return value.map((v: unknown, i: number): SwipePath => one(v, `${where}[${i}]`));
    }
    return one(value, where);
}

/** A pointer held: true (the centre), a point, or several points (as many fingers on a touch screen). */
function pointerOf(value: unknown, where: string): GameAction["pointer"] {
    if (Array.isArray(value)) {
        if (value.length === 0 || value.length > MAX_FINGERS) {
            fail(where, `must be 1 to ${MAX_FINGERS} points (one a finger)`);
        }
        return value.map((v: unknown, i: number): { x: number; y: number } => pointOf(v, `${where}[${i}]`));
    }
    return clickOf(value, where);
}

function inputStep(value: unknown, where: string): InputStep {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const step: InputStep = {};
    const press: string[] | undefined = strings(value.press, `${where}.press`);
    const hold: string[] | undefined = strings(value.hold, `${where}.hold`);
    if (press) {
        step.press = press;
    }
    if (value.holdFrom !== undefined) {
        if (typeof value.holdFrom !== "string" || !value.holdFrom.trim()) {
            fail(`${where}.holdFrom`, "must be a page expression naming the keys to hold");
        }
        step.holdFrom = value.holdFrom;
    }
    if (hold) {
        step.hold = hold;
    }
    const click: InputStep["click"] = clickOf(value.click, `${where}.click`);
    if (click) {
        step.click = click;
    }
    const swipe: InputStep["swipe"] = swipeOf(value.swipe, `${where}.swipe`);
    if (swipe) {
        step.swipe = swipe;
    }
    if (value.clickOn !== undefined) {
        if (typeof value.clickOn !== "string" || !value.clickOn.trim()) {
            fail(`${where}.clickOn`, "must be a CSS selector of the element to click");
        }
        step.clickOn = value.clickOn;
    }
    if (value.type !== undefined) {
        if (typeof value.type !== "string" || value.type.length > MAX_TYPED_CHARS || !TYPED_TEXT.test(value.type)) {
            fail(`${where}.type`, `must be printable ASCII text, ${MAX_TYPED_CHARS} characters at most`);
        }
        step.type = value.type;
    }
    if (value.typeFrom !== undefined) {
        if (typeof value.typeFrom !== "string" || !value.typeFrom.trim()) {
            fail(`${where}.typeFrom`, "must be a page expression giving the text to type");
        }
        step.typeFrom = value.typeFrom;
    }
    const wait: number | undefined = wholeMs(value.waitMs, `${where}.waitMs`, 0, MAX_WAIT_MS, true);
    if (wait !== undefined) {
        step.waitMs = wait;
    }
    const advance: number | undefined = wholeMs(value.advanceMs, `${where}.advanceMs`, 0, 60_000, true);
    if (advance !== undefined) {
        step.advanceMs = advance;
    }
    return step;
}

/** An APK's name in the game's folder: a plain file name, no path. */
const APK_NAME: RegExp = /^[\w][\w.-]{0,120}\.apk$/;

function androidAppOf(value: unknown, where: string): AndroidApp {
    if (value === undefined) {
        return {};
    }
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const apk: string | undefined = str(value.apk, `${where}.apk`, true);
    if (apk !== undefined && !APK_NAME.test(apk)) {
        fail(`${where}.apk`, "must be an .apk file's name in the game's folder (no path)");
    }
    const activity: string | undefined = str(value.activity, `${where}.activity`, true);
    if (activity !== undefined && !ACTIVITY_NAME.test(activity)) {
        fail(`${where}.activity`, "must be an activity of the app: .MainActivity, or its full class name com.example.game.MainActivity");
    }
    return { ...(apk ? { apk } : {}), ...(activity ? { activity } : {}) };
}

export function validateGame(value: unknown, where: string = "game.json"): GameDefinition {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const id: string = str(value.id, `${where}.id`) as string;
    if (!GAME_ID_PATTERN.test(id)) {
        fail(`${where}.id`, "must be lowercase letters, digits and dashes");
    }
    const url: string = str(value.url, `${where}.url`) as string;
    const androidApp: boolean = url.startsWith(ANDROID_APP_SCHEME);
    if (androidApp ? androidPackageOf(url) === undefined : !/^https?:\/\//.test(url)) {
        fail(`${where}.url`, androidApp ? "must be android-app://<package> (a package name: com.example.game)" : "must be an http(s) URL, or android-app://<package>");
    }
    if (!isObject(value.score)) {
        fail(`${where}.score`, "must be an object");
    }
    const score: Record<string, unknown> = value.score;
    const expression: string | undefined = str(score.expression, `${where}.score.expression`, true);
    if (!expression && score.fromState !== true) {
        fail(`${where}.score`, "needs an expression, or fromState: true");
    }
    const android: AndroidApp | undefined = androidApp ? androidAppOf(value.android, `${where}.android`) : undefined;
    if (!androidApp && isObject(value.perception) && value.perception.adapter === Perception.UNITY) {
        fail(`${where}.perception.adapter`, "unity reads an Android game's own objects: the url must be android-app://<package>");
    }
    if (score.ocr === true && (!androidApp || !expression)) {
        fail(`${where}.score.ocr`, "reads an Android game's screen text for its score expression: an android-app:// game with an expression");
    }
    if (!androidApp && value.android !== undefined) {
        fail(`${where}.android`, "is for an Android game (url android-app://<package>)");
    }
    if (androidApp) {
        // What a page has and an app does not: the game is read by its screen and scored from its state.

        const adapter: unknown = isObject(value.perception) ? value.perception.adapter : undefined;
        if (adapter !== Perception.PIXELS && adapter !== Perception.UNITY) {
            fail(`${where}.perception.adapter`, "an Android game is read by its screen (pixels), or a Unity game by its own objects (unity)");
        }
        for (const field of ["clickTarget", "pageStyle", "animationClock", "viewport"]) {
            if (value[field] !== undefined) {
                fail(`${where}.${field}`, "is for a page: an Android game has none");
            }
        }
        for (const [list, name] of [[value.start, "start"], [value.resume, "resume"]] as Array<[unknown, string]>) {
            (Array.isArray(list) ? list : []).forEach((step: unknown, i: number): void => {
                for (const field of ["holdFrom", "typeFrom", "clickOn"]) {
                    if (isObject(step) && step[field] !== undefined) {
                        fail(`${where}.${name}[${i}].${field}`, "acts on a page: an Android game has none (a tap is a click at a point of the screen)");
                    }
                }
            });
        }
    }
    if (!isObject(value.budgets)) {
        fail(`${where}.budgets`, "must be an object");
    }
    const budgets: Record<string, unknown> = value.budgets;
    // Whole seconds and games: the UI and the CLI take no fraction, and a play asked for one would not match.
    const whole: (field: string, max: number) => number = (field: string, max: number): number => {
        const n: number = num(budgets[field], `${where}.budgets.${field}`, 1, max) as number;
        if (!Number.isInteger(n)) {
            fail(`${where}.budgets.${field}`, "must be a whole number");
        }
        return n;
    };
    const start: unknown = value.start;
    if (start !== undefined && !Array.isArray(start)) {
        fail(`${where}.start`, "must be a list of input steps");
    }
    const resume: unknown = value.resume;
    if (resume !== undefined && !Array.isArray(resume)) {
        fail(`${where}.resume`, "must be a list of input steps");
    }
    const seedList: (list: unknown, field: string) => number[] | undefined = (list: unknown, field: string): number[] | undefined => {
        if (list === undefined) {
            return undefined;
        }
        if (!Array.isArray(list) || !list.every((s: unknown): boolean => Number.isInteger(s) && (s as number) >= 0)) {
            fail(`${where}.${field}`, "must be a list of non-negative integers");
        }
        return list as number[];
    };
    const trainSeeds: number[] | undefined = seedList(value.trainSeeds, "trainSeeds");
    const testSeeds: number[] | undefined = seedList(value.testSeeds, "testSeeds");
    const activeVersion: number | undefined = value.activeVersion !== undefined ? (num(value.activeVersion, `${where}.activeVersion`, 1, 1_000_000) as number) : undefined;
    if (activeVersion !== undefined && !Number.isInteger(activeVersion)) {
        fail(`${where}.activeVersion`, "must be an integer");
    }
    return {
        id,
        name: str(value.name, `${where}.name`) as string,
        ...(value.description !== undefined ? { description: str(value.description, `${where}.description`) } : {}),
        url,
        ...(android ? { android } : {}),
        // Left empty, the trainer writes it before the game's first training.
        goal: value.goal === undefined || (typeof value.goal === "string" && !value.goal.trim()) ? "" : (str(value.goal, `${where}.goal`) as string),
        perception: perception(value.perception, `${where}.perception`),
        ...(value.viewport !== undefined ? { viewport: viewport(value.viewport, `${where}.viewport`) } : {}),
        ...(value.bootMs !== undefined ? { bootMs: wholeMs(value.bootMs, `${where}.bootMs`, 0, 30_000) } : {}),
        ...(Array.isArray(start) ? { start: start.map((s: unknown, i: number): InputStep => inputStep(s, `${where}.start[${i}]`)) } : {}),
        ...(value.startFound === true ? { startFound: true } : {}),
        ...(value.online === true ? { online: true } : {}),
        ...(Array.isArray(resume) ? { resume: resume.map((s: unknown, i: number): InputStep => inputStep(s, `${where}.resume[${i}]`)) } : {}),
        score: {
            ...(expression ? { expression } : {}),
            ...(score.fromState === true ? { fromState: true } : {}),
            label: str(score.label, `${where}.score.label`) as string,
            ...(score.ocr === true ? { ocr: true } : {}),
            ...(score.max !== undefined ? { max: num(score.max, `${where}.score.max`, 0, 1e12) } : {}),
        },
        ...(value.clickTarget !== undefined ? { clickTarget: str(value.clickTarget, `${where}.clickTarget`) } : {}),
        ...(value.pageStyle !== undefined ? { pageStyle: pageStyleOf(value.pageStyle, `${where}.pageStyle`) } : {}),
        ...(value.seedable !== undefined ? { seedable: Boolean(value.seedable) } : {}),
        ...(value.animationClock === true ? { animationClock: true } : {}),
        budgets: {
            gameSeconds: whole("gameSeconds", 3_600),
            episodes: whole("episodes", MAX_EPISODES),
            ...(budgets.trainSeconds !== undefined ? { trainSeconds: whole("trainSeconds", 3_600) } : {}),
        },
        ...(trainSeeds ? { trainSeeds } : {}),
        ...(testSeeds ? { testSeeds } : {}),
        ...(value.tags !== undefined ? { tags: strings(value.tags, `${where}.tags`) } : {}),
        ...(value.credits !== undefined ? { credits: str(value.credits, `${where}.credits`) } : {}),
        ...(value.preferredEngine !== undefined ? { preferredEngine: preferredEngine(value.preferredEngine, `${where}.preferredEngine`) } : {}),
        ...playConfigs(value, where),
        ...(activeVersion !== undefined ? { activeVersion } : {}),
    };
}

function playConfig(value: unknown, where: string): PlayConfig {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const version: number | undefined = value.version !== undefined ? (num(value.version, `${where}.version`, 1, 1_000_000) as number) : undefined;
    if (version !== undefined && !Number.isInteger(version)) {
        fail(`${where}.version`, "must be an integer");
    }
    const lagMs: number | undefined = value.lagMs !== undefined ? (num(value.lagMs, `${where}.lagMs`, 0, MAX_CONFIG_LAG_MS) as number) : undefined;
    if (lagMs !== undefined && value.live !== true) {
        fail(`${where}.lagMs`, "is for a live config: with the clock paused a decision is never late");
    }
    return {
        engine: preferredEngine(value.engine, `${where}.engine`),
        ...(value.live === true ? { live: true } : {}),
        ...(version !== undefined ? { version } : {}),
        ...(lagMs !== undefined ? { lagMs } : {}),
    };
}

/** A game's configs (one per engine and clock) and the one it is played with first. */
function playConfigs(value: Record<string, unknown>, where: string): { configs?: PlayConfig[]; preferredConfig?: PlayConfig } {
    if (value.configs !== undefined && (!Array.isArray(value.configs) || value.configs.length === 0)) {
        fail(`${where}.configs`, "must be a non-empty list of configs");
    }
    const configs: PlayConfig[] | undefined = Array.isArray(value.configs)
        ? value.configs.map((c: unknown, i: number): PlayConfig => playConfig(c, `${where}.configs[${i}]`))
        : undefined;
    const key: (c: PlayConfig) => string = (c: PlayConfig): string => `${c.engine}/${Boolean(c.live)}`;
    if (configs && new Set(configs.map(key)).size !== configs.length) {
        fail(`${where}.configs`, "lists an engine with the same clock twice");
    }
    const preferred: PlayConfig | undefined = value.preferredConfig !== undefined ? playConfig(value.preferredConfig, `${where}.preferredConfig`) : undefined;
    if (preferred && configs && !configs.some((c: PlayConfig): boolean => key(c) === key(preferred))) {
        fail(`${where}.preferredConfig`, "must be one of the configs");
    }
    return { ...(configs ? { configs } : {}), ...(preferred ? { preferredConfig: preferred } : {}) };
}

/** A picture for the engine: Jev takes 280 to 1568 pixels a side. */
function screenConfig(value: unknown, where: string): { width: number } {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const width: number = num(value.width, `${where}.width`, 280, 1568) as number;
    if (!Number.isInteger(width)) {
        fail(`${where}.width`, "must be a whole number of pixels");
    }
    return { width };
}

function planConfig(value: unknown, where: string): PlanConfig {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const slots: number = num(value.slots, `${where}.slots`, 2, MAX_PLAN_SLOTS) as number;
    const slotMs: number = num(value.slotMs, `${where}.slotMs`, MIN_TICK_MS, MAX_PLAN_SLOT_MS) as number;
    if (!Number.isInteger(slots)) {
        fail(`${where}.slots`, "must be an integer");
    }
    return { slots, slotMs };
}

function preferredEngine(value: unknown, where: string): EngineKind {
    if (!Object.values(EngineKind).includes(value as EngineKind)) {
        fail(where, `must be one of ${Object.values(EngineKind).join(", ")}`);
    }
    return value as EngineKind;
}

/** How far an action moves the mouse, each way: pixels, or the state field that holds them. */
function lookOf(value: unknown, where: string): GameAction["look"] {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (!isObject(value)) {
        fail(where, "must be { x, y }, each a number of pixels or the name of a state field");
    }
    const look: NonNullable<GameAction["look"]> = {};
    for (const axis of ["x", "y"] as const) {
        const given: unknown = value[axis];
        if (given === undefined || given === null) {
            continue;
        }
        if (typeof given === "string" ? !/^[A-Za-z_$][\w$]{0,60}$/.test(given) : typeof given !== "number" || !Number.isFinite(given) || Math.abs(given) > MAX_LOOK_PX) {
            fail(`${where}.${axis}`, `must be a number of pixels (at most ${MAX_LOOK_PX} either way) or the name of a state field`);
        }
        look[axis] = given as number | string;
    }
    return look.x === undefined && look.y === undefined ? undefined : look;
}

function action(value: unknown, where: string): GameAction {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const id: string = str(value.id, `${where}.id`) as string;
    if (!/^[\w-]{1,40}$/.test(id)) {
        fail(`${where}.id`, "must be a short word (letters, digits, _ and -)");
    }
    const keys: string[] | undefined = strings(value.keys, `${where}.keys`);
    const click: GameAction["click"] = clickOf(value.click, `${where}.click`);
    const pointer: GameAction["pointer"] = pointerOf(value.pointer, `${where}.pointer`);
    const swipe: GameAction["swipe"] = swipeOf(value.swipe, `${where}.swipe`);
    const look: GameAction["look"] = lookOf(value.look, `${where}.look`);
    const clickOn: string | undefined = str(value.clickOn, `${where}.clickOn`, true);
    return {
        id,
        description: str(value.description, `${where}.description`) as string,
        ...(keys ? { keys } : {}),
        ...(click ? { click } : {}),
        ...(pointer ? { pointer } : {}),
        ...(swipe ? { swipe } : {}),
        ...(look ? { look } : {}),
        ...(clickOn ? { clickOn } : {}),
    };
}

export function validateRegressionTest(value: unknown, where: string = "test"): RegressionTest {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const ticks: unknown = value.ticks;
    if (ticks !== "all" && !(Array.isArray(ticks) && ticks.every((t: unknown): boolean => Number.isInteger(t) && (t as number) >= 0))) {
        fail(`${where}.ticks`, 'must be "all" or a list of frame indices');
    }
    return {
        window: str(value.window, `${where}.window`) as string,
        ticks: ticks as "all" | number[],
        ...(value.needsChoice === true ? { needsChoice: true } : {}),
        expect: str(value.expect, `${where}.expect`) as string,
        ...(value.why !== undefined ? { why: str(value.why, `${where}.why`) } : {}),
    };
}

/** One measurement: its mean and scores, its seeds when it names them; anything else it holds kept. */
function measurement(value: unknown, where: string): Record<string, unknown> & { mean: number; scores: number[] } {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    return {
        ...value,
        mean: finite(value.mean, `${where}.mean`),
        scores: numberList(value.scores, `${where}.scores`),
        ...(value.seeds !== undefined ? { seeds: numberList(value.seeds, `${where}.seeds`, true) } : {}),
    };
}

/** Scores on the seeds training never shows the tuner: a measurement that names its seeds. */
function unseenSeeds(value: unknown, where: string): Record<string, unknown> {
    const test: Record<string, unknown> = measurement(value, where);
    return { ...test, seeds: numberList(test.seeds, `${where}.seeds`, true) };
}

/**
 * How a version scored. The numbers the UI shows and the trainer and distiller replay are checked (an
 * imported or hand-edited profile is rendered and played from them); other fields are kept as they are.
 */
function profileResults(value: unknown, where: string): ProfileResults {
    const results: Record<string, unknown> & { mean: number; scores: number[] } = measurement(value, where);
    const out: Record<string, unknown> = {
        ...results,
        gameSeconds: finite(results.gameSeconds, `${where}.gameSeconds`),
        measuredAt: str(results.measuredAt, `${where}.measuredAt`),
    };
    if (results.realtime !== undefined) {
        const realtime: Record<string, unknown> = measurement(results.realtime, `${where}.realtime`);
        out.realtime = {
            ...realtime,
            ...(realtime.lagMs !== undefined ? { lagMs: finite(realtime.lagMs, `${where}.realtime.lagMs`) } : {}),
            // Lags are whole ms, as the seeds are whole numbers: measure replays each one.
            ...(realtime.lagPoints !== undefined ? { lagPoints: numberList(realtime.lagPoints, `${where}.realtime.lagPoints`, true) } : {}),
            ...(realtime.test !== undefined ? { test: unseenSeeds(realtime.test, `${where}.realtime.test`) } : {}),
        };
    }
    if (results.test !== undefined) {
        out.test = unseenSeeds(results.test, `${where}.test`);
    }
    if (results.random !== undefined) {
        out.random = measurement(results.random, `${where}.random`);
    }
    return out as unknown as ProfileResults;
}

export function validateProfile(value: unknown, where: string = "profile"): Profile {
    if (!isObject(value)) {
        fail(where, "must be an object");
    }
    const actions: unknown = value.actions;
    if (!Array.isArray(actions) || actions.length < 1 || actions.length > 32) {
        fail(`${where}.actions`, "must list 1 to 32 actions");
    }
    const parsed: GameAction[] = actions.map((a: unknown, i: number): GameAction => action(a, `${where}.actions[${i}]`));
    const ids: Set<string> = new Set(parsed.map((a: GameAction): string => a.id));
    if (ids.size !== parsed.length) {
        fail(`${where}.actions`, "action ids must be distinct");
    }
    const decideOn: unknown = value.decideOn ?? DecideOn.TICK;
    if (!Object.values(DecideOn).includes(decideOn as DecideOn)) {
        fail(`${where}.decideOn`, `must be one of ${Object.values(DecideOn).join(", ")}`);
    }
    const tests: unknown = value.tests ?? [];
    if (!Array.isArray(tests)) {
        fail(`${where}.tests`, "must be a list");
    }
    return {
        version: num(value.version, `${where}.version`, 1, 1_000_000) as number,
        createdAt: str(value.createdAt, `${where}.createdAt`) as string,
        ...(value.parent !== undefined ? { parent: num(value.parent, `${where}.parent`, 1, 1_000_000) } : {}),
        origin: str(value.origin, `${where}.origin`) as string,
        ...(value.note !== undefined ? { note: str(value.note, `${where}.note`) } : {}),
        extractor: str(value.extractor, `${where}.extractor`) as string,
        instructions: str(value.instructions, `${where}.instructions`) as string,
        actions: parsed,
        decideOn: decideOn as DecideOn,
        tickMs: wholeMs(value.tickMs, `${where}.tickMs`, MIN_TICK_MS, MAX_TICK_MS) as number,
        ...(value.maxHoldMs !== undefined ? { maxHoldMs: num(value.maxHoldMs, `${where}.maxHoldMs`, MIN_TICK_MS, 10_000) } : {}),
        ...(value.askWhen !== undefined ? { askWhen: str(value.askWhen, `${where}.askWhen`) } : {}),
        ...(value.setbackWhen !== undefined ? { setbackWhen: str(value.setbackWhen, `${where}.setbackWhen`) } : {}),
        ...(value.teacher !== undefined ? { teacher: str(value.teacher, `${where}.teacher`) } : {}),
        ...(value.lagAware === true ? { lagAware: true } : {}),
        ...(value.liveOnly === true ? { liveOnly: true } : {}),
        ...(value.plan !== undefined ? { plan: planConfig(value.plan, `${where}.plan`) } : {}),
        ...(value.screen !== undefined ? { screen: screenConfig(value.screen, `${where}.screen`) } : {}),
        tests: tests.map((t: unknown, i: number): RegressionTest => validateRegressionTest(t, `${where}.tests[${i}]`)),
        ...(value.results !== undefined ? { results: profileResults(value.results, `${where}.results`) } : {}),
    };
}
