/**
 * Setbacks: what went wrong for the player while the game went on — a fall, a crash, a life lost, a hit taken. A game's
 * end says nothing of them (a game that puts the player back on its feet ends when its time is up), so training that
 * looks only at how games end never learns of them. What a setback is, is the profile's to say (`setbackWhen`, an
 * expression over the state and the raw input, written by the trainer from the game's own data); this only watches it.
 */

import { Predicate } from "./sandbox";

/** Setbacks closer together than this are one (a crash is a hit, a fall and a stop within a second). */
export const SETBACK_GAP_MS: number = 1_500;
/** Moments of a game kept with their frames and decisions; later ones are only counted. */
export const MAX_SETBACK_MOMENTS: number = 3;
/** The decisions shown of a setback: this long before it, closer together towards it. */
const SHOWN_BEFORE_MS: number[] = [4_000, 3_000, 2_000, 1_500, 1_000, 600, 300, 100, 0];
/** Said of a game whose every mistake ends it: there is nothing to watch, and the trainer is not asked again. */
export const NO_SETBACKS: string = "false";

/** Watches `setbackWhen`: a setback is where it turns true, or, a number, where it goes up. */
export class SetbackWatch {
    private readonly expression: Predicate;
    /** The raw input is large: handed over only to an expression that reads it. */
    private readonly readsRaw: boolean;
    private started: boolean = false;
    private wasTrue: boolean = false;
    private count: number | undefined;
    private lastAtMs: number = -Infinity;
    /** The first error of an expression that failed: a frame it fails on is no setback. */
    error: string | undefined;

    constructor(expression: string, seed?: number) {
        this.expression = new Predicate(expression, ["state", "raw"], seed);
        this.readsRaw = /\braw\b/.test(expression);
    }

    /** Whether a setback began on this frame. The first frame only says how things stand. */
    began(state: unknown, raw: unknown, gameMs: number): boolean {
        let value: unknown;
        try {
            value = this.expression.value(state, this.readsRaw ? raw : null);
        } catch (err: unknown) {
            this.error ??= (err instanceof Error ? err.message : String(err)).slice(0, 300);
            return false;
        }
        let rose: boolean;
        if (typeof value === "number") {
            rose = this.count !== undefined && value > this.count;
            // Followed down too: a new round counts from the start again.
            this.count = value;
        } else {
            rose = this.started && Boolean(value) && !this.wasTrue;
            this.wasTrue = Boolean(value);
        }
        this.started = true;
        if (!rose || gameMs - this.lastAtMs < SETBACK_GAP_MS) {
            return false;
        }
        this.lastAtMs = gameMs;
        return true;
    }
}

/** The decisions that led to a moment, few enough to read: the last one at or before each time in SHOWN_BEFORE_MS. */
export function leadingUp<T extends { gameMs: number }>(ticks: T[], atMs: number): T[] {
    const out: T[] = [];
    let i: number = 0;
    for (const before of SHOWN_BEFORE_MS) {
        while (i + 1 < ticks.length && ticks[i + 1].gameMs <= atMs - before) {
            i++;
        }
        if (ticks[i] && ticks[i].gameMs <= atMs - before && out[out.length - 1] !== ticks[i]) {
            out.push(ticks[i]);
        }
    }
    return out;
}
