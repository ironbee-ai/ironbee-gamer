/**
 * An edge case's script: `function drive(input, memory, info)` written by the trainer, run once a tick in the
 * profile scripts' sandbox (play/sandbox.ts). It gives the inputs of a player, or leaves the tick to the game's own
 * rules (its profile's `teach`), and says when what it is after has happened. What it returns is read strictly here:
 * a script reaches the game through a player's inputs only.
 */

import { ClickPoint, LookMove, PointerHold, StepRequest, SwipePath } from "../devtools/protocol";
import { GameAction } from "../game/types";
import { lookOf, MAX_LOOK_PX } from "../play/look";
import { Extractor, ScriptError } from "../play/sandbox";

/** What a script is given each tick. */
export interface DriveInput {
    /** Game time since the start, ms. */
    ms: number;
    raw: unknown;
    /** What the plan's `watch` expression returned. */
    watch: unknown;
    /** The profile's state, when the game has a profile. */
    state: unknown;
    score: unknown;
    /** What the game's own rules would do now, when it has rules as code. */
    rules: { action: string; keys: string[] } | null;
    /** When the script said it happened. */
    happenedAt: number | null;
}

export interface Drive {
    /** The rules play this tick. */
    rules: boolean;
    input: StepRequest;
    /** What happened, in a few words; none: not yet. */
    happened?: string;
    /** A picture is asked for, with this label. */
    shot?: string;
    note?: string;
    done: boolean;
}

/** A key as Playwright names one: a code or a name, or one printable character. No combination ("Meta+W"). */
const KEY: RegExp = /^(?:[A-Za-z][A-Za-z0-9]{0,19}|[\x21-\x7e])$/;
/** The most keys one tick holds, or presses: more than two hands', for a case that leans on the keyboard. */
export const MAX_KEYS: number = 24;
const MAX_WORDS: number = 200;

function keysOf(value: unknown, field: string): string[] | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    const keys: unknown[] = Array.isArray(value) ? value : [value];
    if (keys.length > MAX_KEYS || keys.some((k: unknown): boolean => typeof k !== "string" || !KEY.test(k))) {
        throw new ScriptError(`${field} must be a list of key names (at most ${MAX_KEYS}), not ${JSON.stringify(value).slice(0, 80)}`);
    }
    return [...new Set(keys as string[])];
}

function pointOf(value: unknown, field: string): ClickPoint {
    const p: { x?: unknown; y?: unknown } = (value ?? {}) as { x?: unknown; y?: unknown };
    const inside: (v: unknown) => boolean = (v: unknown): boolean => typeof v === "number" && v >= 0 && v <= 1;
    if (!inside(p.x) || !inside(p.y)) {
        throw new ScriptError(`${field} must be a point { x, y } with each from 0 to 1`);
    }
    return { x: p.x as number, y: p.y as number };
}

function wordsOf(value: unknown): string | undefined {
    return typeof value === "string" && value.trim() ? value.trim().slice(0, MAX_WORDS) : undefined;
}

/** What a script returned, as inputs: nothing at all leaves the tick to the rules. Throws where it is no player's input. */
export function readDrive(value: unknown): Drive {
    if (value === null || value === undefined) {
        return { rules: true, input: {}, done: false };
    }
    if (typeof value !== "object" || Array.isArray(value)) {
        throw new ScriptError("drive must return an object, or null to leave the tick to the rules");
    }
    const v: Record<string, unknown> = value as Record<string, unknown>;
    const hold: string[] | undefined = keysOf(v.hold, "hold");
    const press: string[] | undefined = keysOf(v.press, "press");
    const click: boolean | ClickPoint | undefined = v.click === true ? true : v.click ? pointOf(v.click, "click") : undefined;
    const pointer: PointerHold | undefined = typeof v.pointer === "boolean" ? v.pointer : v.pointer ? pointOf(v.pointer, "pointer") : undefined;
    let swipe: SwipePath | undefined;
    if (v.swipe) {
        const s: Record<string, unknown> = v.swipe as Record<string, unknown>;
        swipe = { from: pointOf(s.from, "swipe.from"), to: pointOf(s.to, "swipe.to"), ...(typeof s.ms === "number" && s.ms > 0 && s.ms <= 2_000 ? { ms: Math.round(s.ms) } : {}) };
    }
    let look: LookMove | undefined;
    if (v.look) {
        const l: Record<string, unknown> = v.look as Record<string, unknown>;
        const far: (d: unknown) => number = (d: unknown): number => {
            if (d === undefined) {
                return 0;
            }
            if (typeof d !== "number" || !(Math.abs(d) <= MAX_LOOK_PX)) {
                throw new ScriptError(`look must be { x, y } in pixels, at most ${MAX_LOOK_PX} either way`);
            }
            return Math.round(d);
        };
        look = { x: far(l.x), y: far(l.y) };
    }
    const own: boolean = look !== undefined || hold !== undefined || click !== undefined || pointer !== undefined || swipe !== undefined;
    const happened: string | undefined = v.happened === true ? "it happened" : wordsOf(v.happened);
    const shot: string | undefined = v.shot === true ? "asked for" : wordsOf(v.shot);
    const note: string | undefined = wordsOf(v.note);
    return {
        // A key pressed on top of the rules' play is one: the rules go on unless the script holds or points itself.
        rules: v.rules === true || !own,
        input: {
            ...(hold ? { hold } : {}),
            ...(press?.length ? { press } : {}),
            ...(click ? { click } : {}),
            ...(pointer !== undefined ? { pointer } : {}),
            ...(swipe ? { swipe } : {}),
            ...(look ? { look } : {}),
        },
        ...(happened ? { happened } : {}),
        ...(shot ? { shot } : {}),
        ...(note ? { note } : {}),
        done: v.done === true,
    };
}

/** The keys and the pointer of an action of the game's profile, as a tick's input (`fresh`: just decided, even the same again, so its click lands). */
export function actionInput(action: GameAction | undefined, fresh: boolean, state?: unknown): StepRequest {
    const turn: LookMove | undefined = lookOf(action, state);
    return {
        hold: action?.keys ?? [],
        ...(turn ? { look: turn } : {}),
        ...(action?.pointer ? { pointer: action.pointer } : {}),
        ...(action?.click && fresh ? { click: action.click } : {}),
        ...(action?.swipe && fresh ? { swipe: action.swipe } : {}),
        ...(action?.clickOn && fresh ? { clickOn: action.clickOn, ifShown: true } : {}),
    };
}

/** A tick's input beside the held keys, in words. */
export function otherInput(input: StepRequest): string | undefined {
    const parts: string[] = [];
    const at: (p: boolean | ClickPoint | ClickPoint[]) => string = (p: boolean | ClickPoint | ClickPoint[]): string =>
        p === true ? "the centre" : JSON.stringify(p);
    if (input.press?.length) {
        parts.push(`press ${input.press.join(" ")}`);
    }
    if (input.click) {
        parts.push(`click ${at(input.click)}`);
    }
    if (input.pointer) {
        parts.push(`pointer down at ${at(input.pointer)}`);
    }
    if (input.swipe) {
        parts.push("swipe");
    }
    if (input.look) {
        parts.push(`mouse moved ${input.look.x}, ${input.look.y}`);
    }
    return parts.length ? parts.join(", ") : undefined;
}

/** A case's script, compiled: its memory lasts one try. */
export class DriveScript {
    private readonly script: Extractor;

    constructor(source: string, seed: number) {
        this.script = new Extractor(source, seed);
    }

    drive(input: DriveInput): Drive {
        return readDrive(this.script.extract(input, { lagMs: 0, nowMs: input.ms }));
    }
}
