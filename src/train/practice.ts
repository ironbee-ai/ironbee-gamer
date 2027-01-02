/**
 * Practice: the numbers in a version's rules, tried by the thousand without the page.
 *
 * A trainer reads code and writes rules well, but the numbers in them (from how far to brake, how much room to leave)
 * it can only guess, and a training plays each version a handful of times: far too few to tell one number from the next.
 * So once a training, the trainer also writes the game's own moving parts as a small simulation (`createSim`), from the
 * page's code. That is a claim about the game, and it is checked as one:
 *
 *   1. against the games just played: started from their real frames with the decisions made there, the simulation must
 *      come to the states the game came to, and rules playing in it must score about as they did (checkGround);
 *   2. the numbers are then searched in it (searchKnobs), and judged on starts the search never saw;
 *   3. the real game has the last word: the version with the new numbers is kept only if it plays better there, on the
 *      training seeds and on those it is never shown (trainer.ts). A simulation whose first numbers do not is not used again.
 *
 * A game whose moving parts cannot be written so (no code to read, too much hidden) is trained as before.
 */

import { rawFormat } from "../game/open";
import { GameAction, GameDefinition, Profile } from "../game/types";
import { GameFrame } from "../play/player";
import { PracticeGround, PracticeOutcome, PracticeStretch } from "../play/sandbox";
import { NO_SETBACKS, SETBACK_GAP_MS } from "../play/setbacks";
import { parseJsonObject } from "./claude";
import { readKnobs, withKnobs } from "./knobs";

import { existsSync, writeFileSync } from "fs";
import { availableParallelism } from "os";
import path from "path";
import { Worker } from "worker_threads";

/** Real frames the extractor sees before a start: its memory (speeds, counters) is then what it was in the game. */
const WARM_MS: number = 1_500;
/** Starts are taken from the games this far apart. */
const START_EVERY_MS: number = 1_500;
/** How far ahead the simulation is compared with the game, decision for decision. */
const CHECK_MS: number = 1_000;
/**
 * The rules play from each start to where the version's games end: numbers chosen on less take what is near and leave
 * the rest (measured 2026-12-31 at 15 s of a brick game's 60: a version 15 % better in practice, 5 % worse in the game).
 * A start with less than this left is not taken.
 */
const MIN_PLAY_MS: number = 15_000;
const MAX_STARTS: number = 60;
/** A setback costs what the version makes in this long, beside what the simulation takes for it: one is a loss the score may hide. */
const SETBACK_COST_MS: number = 3_000;
/** A field of the state counts in the check when it changed in this share of the stretches. */
const FIELD_CHANGES: number = 0.1;
/** What a simulation must come to before numbers are searched in it. */
const MIN_SKILL: number = 0.5;
/** … and no more than this share of the fields foretold worse than by saying nothing changes: a median hides the one that matters. */
const WRONG_FIELDS: number = 0.25;
const MAX_GAIN_RATIO: number = 2;

/** The rules and the simulation they play in: what a worker compiles. */
export interface GroundSource {
    sim: string;
    extractor: string;
    teacher: string;
    setbackWhen?: string;
    askWhen?: string;
}

/** Real starts, sent to every worker once: too large to go with each job. */
export interface GroundSetting {
    actions: GameAction[];
    tickMs: number;
    /** Each start's warm-up frames. */
    starts: Array<PracticeStretch["warm"]>;
}

export interface GroundJob {
    source: GroundSource;
    runs: Array<{ start: number; seed: number; ticks: number; choices?: string[] }>;
}

export interface GroundReply {
    outcomes?: PracticeOutcome[];
    error?: string;
}

/** Where stretches are played: worker threads, or this one (tests). */
export interface GroundPool {
    size: number;
    run(job: GroundJob): Promise<GroundReply>;
    close(): Promise<void>;
}

/** One job, played: what a worker does. */
export function playGround(setting: GroundSetting, job: GroundJob): GroundReply {
    try {
        const ground: PracticeGround = new PracticeGround(job.source, setting.actions, SETBACK_GAP_MS);
        return {
            outcomes: job.runs.map((r: GroundJob["runs"][number]): PracticeOutcome =>
                ground.run({ warm: setting.starts[r.start], ticks: r.ticks, tickMs: setting.tickMs, seed: r.seed, ...(r.choices ? { choices: r.choices } : {}) })
            ),
        };
    } catch (err: unknown) {
        return { error: err instanceof Error ? err.message : String(err) };
    }
}

const WORKER_FILE: string = path.join(__dirname, "practice-worker.js");

/** Everything on this thread: where the workers are not built (run from the source, as the tests are). */
function onThisThread(setting: GroundSetting): GroundPool {
    return { size: 1, run: async (job: GroundJob): Promise<GroundReply> => playGround(setting, job), close: async (): Promise<void> => undefined };
}

/** Worker threads, half the machine's cores: the games of a training want the others. */
export function workerPool(setting: GroundSetting, size: number = Math.max(1, Math.floor(availableParallelism() / 2))): GroundPool {
    if (!existsSync(WORKER_FILE)) {
        return onThisThread(setting);
    }
    const waiting: Array<{ job: GroundJob; done: (reply: GroundReply) => void }> = [];
    const idle: Worker[] = [];
    const busy: Map<Worker, (reply: GroundReply) => void> = new Map();
    let closed: boolean = false;
    const next: () => void = (): void => {
        while (idle.length && waiting.length) {
            const worker: Worker = idle.pop() as Worker;
            const { job, done }: { job: GroundJob; done: (reply: GroundReply) => void } = waiting.shift() as { job: GroundJob; done: (reply: GroundReply) => void };
            busy.set(worker, done);
            worker.postMessage(job);
        }
    };
    const workers: Set<Worker> = new Set();
    const start: () => void = (): void => {
        // The rules are the trainer's code: none of this process's environment goes with them.
        const worker: Worker = new Worker(WORKER_FILE, { workerData: setting, env: {} });
        workers.add(worker);
        idle.push(worker);
        const settle: (reply: GroundReply) => void = (reply: GroundReply): void => {
            const done: ((reply: GroundReply) => void) | undefined = busy.get(worker);
            busy.delete(worker);
            done?.(reply);
        };
        worker.on("message", (reply: GroundReply): void => {
            settle(reply);
            idle.push(worker);
            next();
        });
        worker.on("error", (err: Error): void => settle({ error: err.message }));
        worker.on("exit", (): void => {
            workers.delete(worker);
            const at: number = idle.indexOf(worker);
            if (at >= 0) {
                idle.splice(at, 1);
            }
            settle({ error: "the practice worker ended" });
            if (!closed && waiting.length) {
                start();
                next();
            }
        });
    };
    for (let i: number = 0; i < size; i++) {
        start();
    }
    return {
        size,
        run: (job: GroundJob): Promise<GroundReply> =>
            new Promise((done: (reply: GroundReply) => void): void => {
                if (closed) {
                    done({ error: "practice is over" });
                    return;
                }
                waiting.push({ job, done });
                next();
            }),
        close: async (): Promise<void> => {
            closed = true;
            for (const w of waiting.splice(0)) {
                w.done({ error: "practice is over" });
            }
            await Promise.all([...workers].map((w: Worker): Promise<number> => w.terminate()));
        },
    };
}

/** A start with what the game did from it: the real frames after it, the decisions made, the points and setbacks. */
export interface RealStart {
    warm: PracticeStretch["warm"];
    /** The decisions of the next CHECK_MS, one a tick, and the frame they led to with its own warm-up. */
    choices: string[];
    after: PracticeStretch["warm"];
    /** What is left of the game from here, and the points a second it made in it. */
    leftMs: number;
    gainPerS: number;
}

/** The starts in these games of `gameSeconds`, a frame every `tickMs`: evenly spaced, each with the frames before and after it. */
export function startsFrom(games: GameFrame[][], tickMs: number, gameSeconds: number): RealStart[] {
    const playMs: number = gameSeconds * 1000;
    const leastMs: number = Math.min(MIN_PLAY_MS, playMs / 2);
    const warmN: number = Math.max(2, Math.round(WARM_MS / tickMs));
    const aheadN: number = Math.max(1, Math.round(CHECK_MS / tickMs));
    const every: number = Math.max(1, Math.round(START_EVERY_MS / tickMs));
    const out: RealStart[] = [];
    const seen: (frames: GameFrame[]) => PracticeStretch["warm"] = (frames: GameFrame[]): PracticeStretch["warm"] =>
        frames.filter((f: GameFrame): boolean => !f.unread).map((f: GameFrame): { raw: unknown; nowMs: number } => ({ raw: f.raw, nowMs: f.gameMs }));
    for (const frames of games) {
        for (let i: number = warmN; i + aheadN < frames.length && playMs - frames[i].gameMs >= leastMs; i += every) {
            const choices: Array<string | undefined> = frames.slice(i, i + aheadN).map((f: GameFrame): string | undefined => f.choice);
            const stretch: GameFrame[] = frames.slice(i - warmN, i + aheadN + 1);
            if (choices.some((c: string | undefined): boolean => c === undefined) || frames[i].unread || stretch[stretch.length - 1].unread) {
                continue;
            }
            const leftMs: number = playMs - frames[i].gameMs;
            out.push({
                warm: seen(frames.slice(i - warmN, i + 1)),
                choices: choices as string[],
                after: seen(stretch),
                leftMs,
                gainPerS: (frames[frames.length - 1].score - frames[i].score) / (leftMs / 1000),
            });
        }
    }
    const step: number = Math.max(1, out.length / MAX_STARTS);
    return Array.from({ length: Math.min(out.length, MAX_STARTS) }, (_: unknown, k: number): RealStart => out[Math.floor(k * step)]);
}

/** A state's values by path ("cars.0.x"), numbers and others. */
function leaves(value: unknown, prefix: string = "", out: Map<string, unknown> = new Map()): Map<string, unknown> {
    if (value !== null && typeof value === "object") {
        for (const [k, v] of Object.entries(value)) {
            leaves(v, prefix ? `${prefix}.${k}` : k, out);
        }
    } else {
        out.set(prefix, value);
    }
    return out;
}

export interface GroundCheck {
    ok: boolean;
    /** The state's fields that changed: how much of the change the simulation foretold, 1 all of it, 0 no better than no change. */
    fields: Array<{ field: string; skill: number }>;
    /** Their median. */
    skill: number;
    /** Points a second of the same rules, in the simulation and in the game. */
    gainPerS: { sim: number; game: number };
    setbacksPerMin: { sim: number; game: number };
    error?: string;
}

function median(values: number[]): number {
    const sorted: number[] = [...values].sort((a: number, b: number): number => a - b);
    return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
}

const mean: (values: number[]) => number = (values: number[]): number => (values.length ? values.reduce((a: number, b: number): number => a + b, 0) / values.length : 0);

/** These stretches over all the pool's threads, in their order. */
async function runAll(pool: GroundPool, source: GroundSource, runs: GroundJob["runs"]): Promise<GroundReply> {
    const parts: GroundReply[] = await Promise.all(split(runs, pool.size).map((part: GroundJob["runs"]): Promise<GroundReply> => pool.run({ source, runs: part })));
    const error: string | undefined = parts.find((p: GroundReply): boolean => p.error !== undefined)?.error;
    return error !== undefined ? { error } : { outcomes: parts.flatMap((p: GroundReply): PracticeOutcome[] => p.outcomes ?? []) };
}

/** The simulation held against the games it was started from. `gameSetbacksPerMin`: as the games counted them. */
export async function checkGround(pool: GroundPool, source: GroundSource, starts: RealStart[], tickMs: number, gameSetbacksPerMin: number): Promise<GroundCheck> {
    const none: GroundCheck = { ok: false, fields: [], skill: 0, gainPerS: { sim: 0, game: mean(starts.map((s: RealStart): number => s.gainPerS)) }, setbacksPerMin: { sim: 0, game: gameSetbacksPerMin } };
    const n: number = starts.length;
    const indices: number[] = starts.map((_: RealStart, i: number): number => i);
    const run: (runs: GroundJob["runs"]) => Promise<GroundReply> = (runs: GroundJob["runs"]): Promise<GroundReply> => runAll(pool, source, runs);
    // The pool's starts are these, then the frames each came to in the game (settingOf).
    const before: GroundReply = await run(indices.map((i: number): GroundJob["runs"][number] => ({ start: i, seed: 1, ticks: 0 })));
    const real: GroundReply = await run(indices.map((i: number): GroundJob["runs"][number] => ({ start: n + i, seed: 1, ticks: 0 })));
    const foretold: GroundReply = await run(indices.map((i: number): GroundJob["runs"][number] => ({ start: i, seed: 1, ticks: starts[i].choices.length, choices: starts[i].choices })));
    const played: GroundReply = await run(indices.map((i: number): GroundJob["runs"][number] => ({ start: i, seed: i + 1, ticks: Math.round(starts[i].leftMs / tickMs) })));
    const error: string | undefined = before.error ?? real.error ?? foretold.error ?? played.error;
    if (error !== undefined || !before.outcomes || !real.outcomes || !foretold.outcomes || !played.outcomes) {
        return { ...none, error: error ?? "nothing was played" };
    }
    const sums: Map<string, { off: number; change: number; changed: number }> = new Map();
    for (const i of indices) {
        const was: Map<string, unknown> = leaves(before.outcomes[i].state), is: Map<string, unknown> = leaves(real.outcomes[i].state), said: Map<string, unknown> = leaves(foretold.outcomes[i].state);
        for (const [field, value] of is) {
            const a: unknown = was.get(field), b: unknown = said.get(field);
            const sum: { off: number; change: number; changed: number } = sums.get(field) ?? { off: 0, change: 0, changed: 0 };
            const apart: (x: unknown, y: unknown) => number = (x: unknown, y: unknown): number => (typeof x === "number" && typeof y === "number" ? Math.abs(x - y) : x === y ? 0 : 1);
            // Another kind of value on either side (a field that came or went) is no distance: left to the fields that are there.
            if (typeof value === "number" && (typeof a !== "number" || (b !== undefined && typeof b !== "number"))) {
                continue;
            }
            const change: number = apart(value, a);
            sum.change += change;
            sum.off += b === undefined ? change : apart(value, b);
            sum.changed += change > 0 ? 1 : 0;
            sums.set(field, sum);
        }
    }
    const fields: GroundCheck["fields"] = [...sums]
        .filter(([, s]: [string, { off: number; change: number; changed: number }]): boolean => s.changed >= Math.max(2, n * FIELD_CHANGES))
        .map(([field, s]: [string, { off: number; change: number; changed: number }]): { field: string; skill: number } => ({ field, skill: Number((1 - s.off / s.change).toFixed(2)) }))
        .sort((a: { skill: number }, b: { skill: number }): number => a.skill - b.skill);
    const seconds: number = played.outcomes.reduce((t: number, o: PracticeOutcome): number => t + (o.ticks * tickMs) / 1000, 0);
    const simGain: number = mean(played.outcomes.map((o: PracticeOutcome, i: number): number => o.gain / (starts[i].leftMs / 1000)));
    const skill: number = median(fields.map((f: { skill: number }): number => f.skill));
    const gainPerS: GroundCheck["gainPerS"] = { sim: simGain, game: none.gainPerS.game };
    const ratio: number = gainPerS.sim / gainPerS.game;
    return {
        ok: skill >= MIN_SKILL && fields.filter((f: { skill: number }): boolean => f.skill < 0).length <= fields.length * WRONG_FIELDS && gainPerS.game > 0 && ratio <= MAX_GAIN_RATIO && ratio >= 1 / MAX_GAIN_RATIO,
        fields,
        skill,
        gainPerS,
        setbacksPerMin: { sim: (played.outcomes.reduce((t: number, o: PracticeOutcome): number => t + o.setbacks, 0) / Math.max(1, seconds)) * 60, game: gameSetbacksPerMin },
    };
}

/** Whether two versions of the rules decide the same from the same real frames: the numbers named must change nothing. */
export async function sameDecisions(pool: GroundPool, was: GroundSource, is: GroundSource, starts: RealStart[], tickMs: number): Promise<{ same: boolean; why?: string }> {
    const ticks: number = Math.round(CHECK_MS / tickMs);
    const runs: GroundJob["runs"] = starts.map((_: RealStart, start: number): GroundJob["runs"][number] => ({ start, seed: 1, ticks }));
    const [a, b]: GroundReply[] = await Promise.all([runAll(pool, was, runs), runAll(pool, is, runs)]);
    if (!a.outcomes || !b.outcomes) {
        return { same: false, why: b.error ?? a.error ?? "nothing was played" };
    }
    // The same world, the same seed: the first decision that differs shows in the state a second later.
    const other: number = b.outcomes.findIndex((o: PracticeOutcome, i: number): boolean => JSON.stringify(o.state) !== JSON.stringify(a.outcomes?.[i].state));
    return other < 0 ? { same: true } : { same: false, why: `a second from the same start they came to ${JSON.stringify(b.outcomes[other].state).slice(0, 600)} instead of ${JSON.stringify(a.outcomes[other].state).slice(0, 600)}` };
}

/** What the workers are given: every start, then the frames each came to in the game. */
export function settingOf(starts: RealStart[], actions: GameAction[], tickMs: number): GroundSetting {
    return { actions, tickMs, starts: [...starts.map((s: RealStart): PracticeStretch["warm"] => s.warm), ...starts.map((s: RealStart): PracticeStretch["warm"] => s.after)] };
}

function split<T>(items: T[], parts: number): T[][] {
    const size: number = Math.max(1, Math.ceil(items.length / parts));
    const out: T[][] = [];
    for (let i: number = 0; i < items.length; i += size) {
        out.push(items.slice(i, i + size));
    }
    return out;
}

/** What of a profile plays in the practice ground. */
type Rules = Pick<Profile, "extractor" | "teacher" | "setbackWhen" | "askWhen">;

/** The profile as the practice ground plays it. */
export function groundSource(profile: Rules, sim: string): GroundSource {
    return {
        sim,
        extractor: profile.extractor,
        teacher: profile.teacher ?? "",
        ...(profile.setbackWhen && profile.setbackWhen !== NO_SETBACKS ? { setbackWhen: profile.setbackWhen } : {}),
        ...(profile.askWhen ? { askWhen: profile.askWhen } : {}),
    };
}

/** The numbers a profile has to try: its extractor's and its teacher's KNOBS that are not 0 (a 0 has no size to try around). */
interface Knob {
    in: "extractor" | "teacher";
    name: string;
    value: number;
}

export function knobsOf(profile: Pick<Profile, "extractor" | "teacher">): Knob[] {
    return (["extractor", "teacher"] as const).flatMap((where: "extractor" | "teacher"): Knob[] =>
        Object.entries(readKnobs(profile[where] ?? ""))
            .filter(([, value]: [string, number]): boolean => value !== 0)
            .map(([name, value]: [string, number]): Knob => ({ in: where, name, value }))
    );
}

function profileWith<P extends Pick<Profile, "extractor" | "teacher">>(profile: P, knobs: Knob[], scales: number[]): P {
    const values: { extractor: Record<string, number>; teacher: Record<string, number> } = { extractor: {}, teacher: {} };
    knobs.forEach((k: Knob, i: number): void => {
        values[k.in][k.name] = k.value * Math.exp(scales[i]);
    });
    return { ...profile, extractor: withKnobs(profile.extractor, values.extractor), ...(profile.teacher ? { teacher: withKnobs(profile.teacher, values.teacher) } : {}) };
}

export interface SearchOptions {
    pool: GroundPool;
    sim: string;
    starts: RealStart[];
    tickMs: number;
    /** Wall time the search may take. */
    budgetMs: number;
    seed?: number;
    signal?: AbortSignal;
    onProgress?(tried: number, part: number): void;
}

export interface SearchResult<P> {
    profile: P;
    /** Sets of numbers tried, and stretches of play in all. */
    tried: number;
    stretches: number;
    /** What the old and the new numbers make on the starts the search never saw (points a stretch, setbacks taken off). */
    before: number;
    after: number;
    setbacks: { before: number; after: number };
    changes: Array<{ name: string; from: number; to: number }>;
}

/** Numbers are tried by the handful: each generation around the best of the last, narrower where they agree. */
const POPULATION: number = 24;
const ELITES: number = 6;
const START_SPREAD: number = 0.25;
const MIN_SPREAD: number = 0.02;
/** First each number alone, this many times itself: one far off is not found by small steps, which stop at the nearest gain. */
const SWEEP: number[] = [0.5, 0.7, 1.4, 2];
/** A set of numbers is tried on this many starts at least, and on as many as leave the sweep, and a generation, these parts of the time. */
const LEAST_STARTS: number = 8;
const SWEEP_PART: number = 0.3;
const GENERATION_PART: number = 0.1;
/** No number leaves this range around the one the trainer wrote: past it, it is another rule. */
const MAX_SCALE: number = Math.log(3);
/** New numbers must beat the old by this many standard errors, start by start, on starts the search never saw. */
const SURE: number = 2;

/** A set of numbers (each as the logarithm of its scale) and what it was worth. */
interface Scored {
    scales: number[];
    value: number;
}

/** `n` of these, evenly spaced, from another one on each round. */
function spreadOut(items: number[], n: number, round: number): number[] {
    const count: number = Math.min(n, items.length);
    const step: number = items.length / count;
    return Array.from({ length: count }, (_: unknown, i: number): number => items[(Math.floor(i * step) + round) % items.length]);
}

/** A seeded random number, uniform: the same search every time (splitmix32). */
function seeded(seed: number): () => number {
    let a: number = seed | 0;
    return (): number => {
        a = (a + 0x9e3779b9) | 0;
        let t: number = a ^ (a >>> 16);
        t = Math.imul(t, 0x21f0aaad);
        t ^= t >>> 15;
        t = Math.imul(t, 0x735a2d97);
        return ((t ^ (t >>> 15)) >>> 0) / 4294967296;
    };
}

/**
 * Better numbers for the rules, by playing them in the simulation (the cross-entropy method): undefined when none beats
 * the old ones on starts kept aside, or there is nothing to try.
 */
export async function searchKnobs<P extends Rules>(profile: P, options: SearchOptions): Promise<SearchResult<P> | undefined> {
    const { pool, tickMs } = options;
    const knobs: Knob[] = knobsOf(profile);
    if (!knobs.length || options.starts.length < 6) {
        return undefined;
    }
    const all: number[] = options.starts.map((_: RealStart, i: number): number => i);
    // Every third start is kept aside: numbers are chosen on the others.
    const kept: number[] = all.filter((i: number): boolean => i % 3 === 2);
    const used: number[] = all.filter((i: number): boolean => i % 3 !== 2);
    let stretches: number = 0;
    let costPerSetback: number = 0;
    const play: (scales: number[], starts: number[], seed: number) => Promise<PracticeOutcome[] | undefined> = async (scales: number[], starts: number[], seed: number): Promise<PracticeOutcome[] | undefined> => {
        const source: GroundSource = groundSource(profileWith(profile, knobs, scales), options.sim);
        const reply: GroundReply = await pool.run({ source, runs: starts.map((start: number): GroundJob["runs"][number] => ({ start, seed: seed * 1000 + start + 1, ticks: Math.round(options.starts[start].leftMs / tickMs) })) });
        stretches += reply.outcomes?.length ?? 0;
        return reply.outcomes;
    };
    const worth: (o: PracticeOutcome) => number = (o: PracticeOutcome): number => o.gain - costPerSetback * o.setbacks;
    const rand: () => number = seeded(options.seed ?? 1);
    const normal: () => number = (): number => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
    const zero: number[] = knobs.map((): number => 0);
    const begun: number = Date.now();
    const first: PracticeOutcome[] | undefined = await play(zero, used, 0);
    if (!first) {
        return undefined;
    }
    costPerSetback = Math.max(0, mean(first.map((o: PracticeOutcome, i: number): number => o.gain / options.starts[used[i]].leftMs))) * SETBACK_COST_MS;
    const until: number = begun + options.budgetMs;
    const over: () => boolean = (): boolean => Date.now() >= until || options.signal?.aborted === true;
    /** The starts a set of numbers is tried on: all, or as many as let `sets` of them be tried in `part` of the time. */
    const startsFor: (sets: number, part: number) => number = (sets: number, part: number): number =>
        Math.max(LEAST_STARTS, Math.floor((options.budgetMs * part * pool.size) / (sets * Math.max(0.01, (Date.now() - begun) / used.length))));
    const eachSweep: number = startsFor(knobs.length * SWEEP.length, SWEEP_PART);
    const eachSet: number = Math.min(Math.ceil(used.length / 2), startsFor(POPULATION, GENERATION_PART));
    /** These sets of numbers, all on the same starts and seeds (they differ by their numbers alone), as many as the time allows. */
    const score: (sets: number[][], starts: number[], round: number) => Promise<Scored[]> = async (sets: number[][], starts: number[], round: number): Promise<Scored[]> => {
        const scored: Scored[] = [];
        let next: number = 0;
        await Promise.all(
            Array.from({ length: pool.size }, async (): Promise<void> => {
                while (next < sets.length && !over()) {
                    const scales: number[] = sets[next++];
                    const outcomes: PracticeOutcome[] | undefined = await play(scales, starts, round);
                    if (outcomes) {
                        scored.push({ scales, value: mean(outcomes.map(worth)) });
                    }
                }
            })
        );
        return scored;
    };
    let tried: number = 0;
    const progress: () => void = (): void => options.onProgress?.(tried, Math.min(1, 1 - (until - Date.now()) / options.budgetMs));
    const sweepOn: number[] = spreadOut(used, eachSweep, 0);
    const alone: Scored[] = await score([zero, ...knobs.flatMap((_: Knob, k: number): number[][] => SWEEP.map((times: number): number[] => zero.map((z: number, i: number): number => (i === k ? Math.log(times) : z))))], sweepOn, 0);
    tried += alone.length;
    // The one that helped most, if any did: what else helps is found around it.
    let centre: number[] = alone.reduce((a: Scored, b: Scored): Scored => (b.value > a.value ? b : a), { scales: zero, value: alone.find((a: Scored): boolean => a.scales === zero)?.value ?? Infinity }).scales;
    let spread: number[] = knobs.map((): number => START_SPREAD);
    progress();
    for (let generation: number = 1; !over(); generation++) {
        const sets: number[][] = Array.from({ length: POPULATION }, (_: unknown, k: number): number[] =>
            k === 0 ? centre : centre.map((c: number, i: number): number => Math.max(-MAX_SCALE, Math.min(MAX_SCALE, c + spread[i] * normal())))
        );
        const scored: Scored[] = await score(sets, spreadOut(used, eachSet, generation), generation);
        tried += scored.length;
        // Cut off by the time: the best of a few is no guide.
        if (scored.length < POPULATION / 2) {
            break;
        }
        const best: number[][] = scored.sort((a: Scored, b: Scored): number => b.value - a.value).slice(0, ELITES).map((x: Scored): number[] => x.scales);
        // Half the way to the best of this generation: a handful of starts is a noisy judge.
        centre = centre.map((c: number, i: number): number => c + 0.5 * (mean(best.map((e: number[]): number => e[i])) - c));
        spread = spread.map((was: number, i: number): number => {
            const m: number = mean(best.map((e: number[]): number => e[i]));
            const now: number = Math.sqrt(mean(best.map((e: number[]): number => (e[i] - m) ** 2)));
            return Math.max(MIN_SPREAD, 0.7 * was + 0.3 * now);
        });
        progress();
    }
    if (options.signal?.aborted || tried === 0) {
        return undefined;
    }
    const judge: (scales: number[]) => Promise<PracticeOutcome[]> = async (scales: number[]): Promise<PracticeOutcome[]> =>
        (await Promise.all([1, 2, 3, 4].map((k: number): Promise<PracticeOutcome[] | undefined> => play(scales, kept, 10_000 + k)))).flatMap((o: PracticeOutcome[] | undefined): PracticeOutcome[] => o ?? []);
    const [old, found]: PracticeOutcome[][] = await Promise.all([judge(zero), judge(centre)]);
    if (!old.length || old.length !== found.length) {
        return undefined;
    }
    const gains: number[] = found.map((o: PracticeOutcome, i: number): number => worth(o) - worth(old[i]));
    const gain: number = mean(gains);
    const error: number = Math.sqrt(mean(gains.map((g: number): number => (g - gain) ** 2)) / gains.length);
    if (gain <= SURE * error) {
        return undefined;
    }
    return {
        profile: profileWith(profile, knobs, centre),
        tried,
        stretches,
        before: mean(old.map(worth)),
        after: mean(found.map(worth)),
        setbacks: { before: old.reduce((t: number, o: PracticeOutcome): number => t + o.setbacks, 0), after: found.reduce((t: number, o: PracticeOutcome): number => t + o.setbacks, 0) },
        changes: knobs.map((k: Knob, i: number): { name: string; from: number; to: number } => ({ name: k.name, from: k.value, to: Number((k.value * Math.exp(centre[i])).toPrecision(4)) })),
    };
}

export interface GroundPromptInput {
    game: GameDefinition;
    profile: Profile;
    files: Array<{ path: string; what: string }>;
    /** The rules are to be written again: their numbers are not named yet, or they are too slow (`decisionMs`). */
    rewritten: boolean;
    decisionMs?: number;
}

/** Asked once a training: the game's moving parts as a simulation, and the rules with their numbers named. */
export function groundPrompt(input: GroundPromptInput): string {
    const { game, profile } = input;
    return `An automated player plays a game by rules written as code. The numbers in those rules (from how far, how much, how soon) were guessed; the way to get them right is to try them many thousand times, and the real game is far too slow for that. Write a small simulation of the game's moving parts, from the game's own code, in which the rules can be played without the page.

GAME: ${game.goal}
SCORE: ${game.score.label}${game.score.expression ? `, read from the page as: ${game.score.expression}` : ""}
RAW INPUT (\`raw\`, what the player reads of the page each decision): ${rawFormat(game)}
${typeof game.perception.read === "string" ? `It is made on the page by: ${game.perception.read}\n` : ""}
THE PLAYER, every ${profile.tickMs} ms of game time: state = extract(raw, memory, info); action = teach(state); the action's keys are held until the next decision.
EXTRACTOR: ${profile.extractor}
TEACHER: ${profile.teacher}
ACTIONS: ${JSON.stringify(profile.actions)}
${profile.setbackWhen && profile.setbackWhen !== NO_SETBACKS ? `SETBACKS (what goes wrong while the game goes on) are found by: ${profile.setbackWhen}\n` : ""}
FILES you may Read (in the current directory):
${input.files.map((f: { path: string; what: string }): string => `  - ${f.path}: ${f.what}`).join("\n")}

THE SIMULATION: \`function createSim(raw, random) { … }\` returns an object with
  - step(action, ms): moves the world on by ms of game time with this action in force (one of ACTIONS, whole: its keys, click, …; a "look" named by a state field comes as its number of pixels). Take the game's own step inside it (a frame is 16 ms) where the code moves by the frame;
  - raw(): the raw input as it is now, in exactly the format above: every field of it, not only those read today (the rules will be written again and may read others), with the same meaning, sign, units and order; the extractor is run on it as on the page's;
  - score(): the points made since the start (0 at first), counted as the game counts them;
  - over(): true once the game has ended.
It starts from one real \`raw\` frame, taken anywhere in a game, and is played on to where the game's measured time ends (up to ${game.budgets.gameSeconds} s). It is plain JavaScript in a bare sandbox (no DOM, no console, no require), and must be fast: well under 0.1 ms a step.
PORT the game's code, do not invent: how the player moves and answers its keys (the same constants, limits, delays and order of things), how other things move, what counts as a hit or a fall and what it costs, how points are made. What only draws or sounds, leave out. What the raw frame does not tell (hidden speeds, what comes into view later), take from the frame where it can be worked out, else from the code's own way of making it, with random() where the game draws at random. Things further on than the frame shows must keep coming as they do in the game, not run out.
It is checked against real games: started from real frames with the decisions made there, it must come to the state the game came to one second later, and the rules played in it must score and fail about as often as they do in the game. A simulation easier than the game is worse than none.
${input.rewritten
        ? `
THE RULES WITH NAMED NUMBERS: give the extractor and the teacher again, the same in everything they do, with the numbers worth trying (margins, distances, times ahead, limits, strengths of a correction) gathered in one object at the top of the function that uses them: \`var KNOBS = { name: number, … };\`, plain numbers only, read from it wherever they are used. 5 to 20 in all: those that decide how well it plays. Not the game's own constants, not units or counts of things. Every decision must come out exactly as before.${
    input.decisionMs !== undefined
        ? ` They take ${input.decisionMs.toFixed(1)} ms a decision now, far too long to be played by the thousand: write them to take well under 1 ms, with the same outcome (work out once and keep in memory what does not change, look things up instead of scanning for them, flat arrays instead of objects, no strings as keys in a loop, stop a search where the rest cannot change its answer).`
        : ""
}
`
        : ""}
Reply with ONLY a JSON object, no prose, no code fence. Where the game's moving parts cannot be written this way (its code is not among the files, or what matters cannot be told from the frame), "sim" is null and "why" says so:
{"sim": "<the full source of function createSim(raw, random) {...}>" | null${input.rewritten ? ', "extractor": "<full source>", "teacher": "<full source>"' : ""}, "why": "<what it covers and what it leaves out, 1-3 sentences>"}`;
}

/** The simulation did not hold: what the check found, for one more try. */
export function groundRepairPrompt(prompt: string, reply: string, check: GroundCheck, decisions: string | undefined): string {
    const said: string = check.error !== undefined
        ? `It failed: ${check.error}`
        : `One second after a real frame, with the decisions made in the game, this is how much of each state field's change it foretold (1: all of it; 0: no better than saying nothing changes; below 0: worse), the worst first: ${JSON.stringify(check.fields)}. ` +
          `Their median is ${check.skill}; ${MIN_SKILL} at least is needed, and no more than a quarter of the fields below 0. The rules make ${check.gainPerS.sim.toFixed(2)} points a second in it against ${check.gainPerS.game.toFixed(2)} in the game, and ${check.setbacksPerMin.sim.toFixed(1)} setbacks a minute against ${check.setbacksPerMin.game.toFixed(1)}.`;
    return `${prompt}

YOUR LAST REPLY:
${reply}

IT WAS CHECKED AGAINST THE REAL GAMES. ${said}${decisions !== undefined ? ` The rules written again are not the same rules: ${decisions}` : ""}
Find out why in the game's code and the recorded frames, and reply again in full, in the same format.`;
}

/** The simulation a training practises in, with the real starts it was checked on. */
export interface Ground {
    sim: string;
    starts: RealStart[];
}

export interface GroundRequest {
    game: GameDefinition;
    profile: Profile;
    /** The games the profile just played, frame by frame. */
    games: GameFrame[][];
    gameSeconds: number;
    setbacksPerMin: number;
    /** The page's code, for the trainer to Read. */
    files: Array<{ path: string; what: string }>;
    workDir: string;
    /** The simulation an earlier training wrote: checked again, and used where it still holds. */
    saved?: string;
    ask(prompt: string): Promise<string>;
    log(line: string): void;
    signal?: AbortSignal;
}

/**
 * Rules slower than this a decision (a deep search each time) cannot be played some hundreds of games in the time there
 * is: the trainer writes them faster, the same in what they decide (measured 2026-12-31: 14.8 ms to under 1).
 */
const MAX_DECISION_MS: number = 2;
const TIMED_TICKS: number = 20;
const NOT_CHECKED: GroundCheck = { ok: false, fields: [], skill: 0, gainPerS: { sim: 0, game: 0 }, setbacksPerMin: { sim: 0, game: 0 } };

/** How long the rules take a decision, on real frames: measured before anything is asked of the trainer. */
async function decisionTime(pool: GroundPool, profile: Profile, starts: RealStart[]): Promise<number> {
    const still: string = "function createSim(raw) { return { step: function () {}, raw: function () { return raw; }, score: function () { return 0; } }; }";
    const runs: GroundJob["runs"] = spreadOut(starts.map((_: RealStart, i: number): number => i), LEAST_STARTS, 0).map((start: number): GroundJob["runs"][number] => ({ start, seed: 1, ticks: TIMED_TICKS }));
    // The first run compiles: not counted.
    await pool.run({ source: groundSource(profile, still), runs: runs.slice(0, 1) });
    const began: number = Date.now();
    await pool.run({ source: groundSource(profile, still), runs });
    return (Date.now() - began) / runs.reduce((t: number, r: GroundJob["runs"][number]): number => t + TIMED_TICKS + starts[r.start].warm.length, 0);
}

/** Frames of real play the trainer is given to Read: three stretches of this long. */
const RECORDED_MS: number = 2_000;
/** Replies: the first, and as many repairs, told what the check found. */
const GROUND_REPLIES: number = 3;

function writeRecorded(request: GroundRequest): { path: string; what: string } {
    const n: number = Math.round(RECORDED_MS / request.profile.tickMs);
    const stretches: string[] = request.games.slice(0, 3).map((frames: GameFrame[], k: number): string => {
        const from: number = Math.floor((frames.length * (k + 1)) / 5);
        return `[${frames.slice(from, from + n).map((f: GameFrame): string => JSON.stringify({ gameMs: f.gameMs, choice: f.choice, score: f.score, raw: f.raw })).join(",\n")}]`;
    });
    writeFileSync(path.join(request.workDir, "recorded.json"), `[\n${stretches.join(",\n")}\n]`);
    return {
        path: "./recorded.json",
        what: `${stretches.length} stretches of ${RECORDED_MS / 1000} s of real games, a frame a line, ${request.profile.tickMs} ms apart: the raw input, the score, and the action in force from it to the next`,
    };
}

const percent: (part: number) => string = (part: number): string => `${Math.round(part * 100)} %`;

/**
 * The game's moving parts as a simulation that holds against the games just played, and the profile with its numbers
 * named (the same rules); undefined where there is none: the game is then trained without practice.
 */
export async function makeGround(request: GroundRequest): Promise<{ ground: Ground; profile: Profile } | undefined> {
    const { profile, workDir } = request;
    const starts: RealStart[] = startsFrom(request.games, profile.tickMs, request.gameSeconds);
    if (starts.length < LEAST_STARTS) {
        request.log("  practice: these games are too short to take starts from");
        return undefined;
    }
    const needsKnobs: boolean = knobsOf(profile).length === 0;
    const pool: GroundPool = workerPool(settingOf(starts, profile.actions, profile.tickMs));
    const stop: () => void = (): void => void pool.close();
    request.signal?.addEventListener("abort", stop, { once: true });
    const holds: (check: GroundCheck) => string = (check: GroundCheck): string =>
        check.error !== undefined
            ? check.error
            : `a second ahead it foretells ${percent(Math.max(0, check.skill))} of what changes; the rules make ${check.gainPerS.sim.toFixed(2)} points a second in it, ${check.gainPerS.game.toFixed(2)} in the game`;
    try {
        const decisionMs: number = await decisionTime(pool, profile, starts);
        const slow: boolean = decisionMs > MAX_DECISION_MS;
        const rewritten: boolean = needsKnobs || slow;
        if (request.saved !== undefined && !rewritten) {
            const check: GroundCheck = await checkGround(pool, groundSource(profile, request.saved), starts, profile.tickMs, request.setbacksPerMin);
            request.log(`  practice: the simulation of an earlier training ${check.ok ? "still holds" : "no longer holds"} (${holds(check)})`);
            if (check.ok) {
                return { ground: { sim: request.saved, starts }, profile };
            }
        }
        const prompt: string = groundPrompt({ game: request.game, profile, files: [...request.files, writeRecorded(request)], rewritten, ...(slow ? { decisionMs } : {}) });
        writeFileSync(path.join(workDir, "practice-prompt.md"), prompt);
        let next: string = prompt;
        for (let k: number = 1; k <= GROUND_REPLIES && !request.signal?.aborted; k++) {
            const started: number = Date.now();
            const text: string = await request.ask(next);
            writeFileSync(path.join(workDir, `practice-reply-${k}.txt`), text);
            const reply: Record<string, unknown> = parseJsonObject(text);
            if (typeof reply.sim !== "string" || !reply.sim.trim()) {
                request.log(`  practice: this game cannot be practised without its page: ${String(reply.why ?? "no reason given").slice(0, 400)}`);
                return undefined;
            }
            const named: Profile = {
                ...profile,
                ...(rewritten && typeof reply.extractor === "string" ? { extractor: reply.extractor } : {}),
                ...(rewritten && typeof reply.teacher === "string" ? { teacher: reply.teacher } : {}),
            };
            const namedMs: number = slow ? await decisionTime(pool, named, starts) : decisionMs;
            const tooSlow: string | undefined = namedMs > MAX_DECISION_MS ? `the rules you wrote take ${namedMs.toFixed(1)} ms a decision, ${MAX_DECISION_MS} at most is needed` : undefined;
            const same: { same: boolean; why?: string } =
                rewritten && tooSlow === undefined ? await sameDecisions(pool, groundSource(profile, reply.sim), groundSource(named, reply.sim), starts, profile.tickMs) : { same: true };
            const source: GroundSource = groundSource(named, reply.sim);
            const check: GroundCheck = tooSlow === undefined ? await checkGround(pool, source, starts, profile.tickMs, request.setbacksPerMin) : { ...NOT_CHECKED, error: tooSlow };
            request.log(`  practice: a simulation written from the game's code (${Math.round((Date.now() - started) / 1000)} s): ${holds(check)}${same.same ? "" : "; the rules written again decide otherwise"}`);
            if (check.ok && same.same) {
                return { ground: { sim: reply.sim, starts }, profile: named };
            }
            next = groundRepairPrompt(prompt, text, check, same.same ? undefined : (same.why ?? "they decide otherwise"));
        }
        request.log("  practice: no simulation held against the real games: trained without it");
        return undefined;
    } finally {
        request.signal?.removeEventListener("abort", stop);
        await pool.close();
    }
}

/** Better numbers for these rules, tried in the ground for `budgetMs`; undefined when none are, or the rules name none. */
export async function practise(ground: Ground, profile: Profile, budgetMs: number, options: { signal?: AbortSignal; onProgress?: SearchOptions["onProgress"] } = {}): Promise<SearchResult<Profile> | undefined> {
    if (!profile.teacher || !knobsOf(profile).length) {
        return undefined;
    }
    const pool: GroundPool = workerPool(settingOf(ground.starts, profile.actions, profile.tickMs));
    const stop: () => void = (): void => void pool.close();
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
        return await searchKnobs(profile, { pool, sim: ground.sim, starts: ground.starts, tickMs: profile.tickMs, budgetMs, ...options });
    } finally {
        options.signal?.removeEventListener("abort", stop);
        await pool.close();
    }
}

/** What practice did, in a line: for the log, the version's note and the tuner's history. */
export function practiceNote(found: SearchResult<Profile>): string {
    const moved: string[] = found.changes
        .filter((c: { from: number; to: number }): boolean => Math.abs(c.to / c.from - 1) >= 0.1)
        .map((c: { name: string; from: number; to: number }): string => `${c.name} ${c.from} → ${c.to}`);
    return `${found.tried} sets of numbers tried over ${found.stretches} simulated games: ${found.before.toFixed(1)} → ${found.after.toFixed(1)} there (${moved.length ? moved.join(", ") : "small changes only"})`;
}
