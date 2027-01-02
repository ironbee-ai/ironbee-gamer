/**
 * The game's tester: the trainer works out a game's edge cases — from how it is played, its code and its pictures —
 * and writes a script for each; every case is tried in the real game, from a fresh load, the game's own rules playing
 * up to where the case begins; then the trainer judges each try from its pictures and its readings, what is drawn as
 * much as what happened. A script that missed is written again once, and a fault found is looked for a second time, its
 * moment played slowly for the film; last, the trainer says where in the picture and in the film each one is.
 *
 * The plan is worked out after the game was seen played normally: those pictures are what the others are compared with,
 * and are judged themselves. The tries run one after the other (a page drawn with the GPU shares it badly); the
 * judgements run beside them. A page's `watch` expression and the score are read for the scripts and the judge: no
 * engine plays here, and nothing is kept in the game's profile.
 */

import { GameBrowser, RecordingStopped } from "../devtools/client";
import { Adapter, androidPackageOf, OpenRequest, OpenResult, ProbeResult, StepRequest, StepResult } from "../devtools/protocol";
import { pausedTickMs } from "../game/configs";
import { openRequest, rawFormat } from "../game/open";
import { GameAction, GameDefinition, Profile } from "../game/types";
import { TickEvent } from "../play/player";
import { inputSteps, Resumes } from "../play/rounds";
import { Extractor, Predicate, Teacher } from "../play/sandbox";
import { guardState } from "../play/guard";
import { collectPageCode, PROBE_BOOT_MS } from "../reader/page-reader";
import { ProgressStage, RunProgress, StageState } from "../run/progress";
import { TrainerError } from "../train/claude";
import { sleep } from "../util/time";
import { cutClip, clipWindow, isChoppy, Mark, stillOf, TryVideo } from "./clip";
import { actionInput, Drive, DriveInput, DriveScript, otherInput } from "./drive";
import { againOf, againPrompt, EdgePlan, Judgement, judgementOf, judgePrompt, LookedAt, MAX_CASES, MAX_ONLINE_CASES, planOf, planPrompt, Repair, repairOf, repairPrompt, spotOf, spotPrompt } from "./prompts";
import { withoutLow, writeReport } from "./report";
import { EdgeArea, EdgeCase, EdgeClip, EdgeFinding, EdgeReport, EdgeResult, EdgeShot, EdgeTick, EdgeTry, EdgeVerdict, FindingKind, Severity } from "./types";

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import path from "path";

/** Cases worked out in one round: more scripts than this in one reply risk its being cut off. */
const ROUND_CASES: number = 12;
const DEFAULT_TICK_MS: number = 96;
const DEFAULT_SEED: number = 101;
/** Times a page is opened before the try is given up. */
const OPEN_TRIES: number = 2;
/** Judgements asked at the same time. */
const JUDGES: number = 3;
const MAX_SHOTS: number = 10;
/** Pictures of the normal play the judge of a case is shown. */
const NORMAL_SHOTS: number = 4;
/** After a case happened, pictures this long later (game ms). */
const SHOTS_AFTER_MS: number[] = [400, 1_500];
/** After the game is over, played on this long with nothing held: the last picture shows its end. */
const OVER_MS: number = 2_500;
/** A reading that stands still this long is told to the judge. */
const STILL_MS: number = 4_000;
const MAX_FACTS_CHARS: number = 700;
const MAX_PAGE_ERRORS: number = 5;
/** What the page tool says when the clock itself fell short: this app's measure, not an error of the game's. */
const CLOCK_SHORT: string = "game time ran short";
const NORMAL_ID: string = "normal-play";
/** A fault's moment is played at this part of the clock's speed for its film, from this long before it to this long after. */
const SLOW_PACE: number = 0.3;
const SLOW_BEFORE_MS: number = 1_600;
const SLOW_AFTER_MS: number = 1_400;
/** The frames of a video looked at to find the fault's own, in seconds from its moment: close together where a car goes by in a blink. */
const LOOK_AT_S: number[] = [-1.4, -1, -0.7, -0.5, -0.4, -0.3, -0.2, -0.1, 0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.7, 1, 1.4];
/** Pictures of the try looked at beside the one named for a fault. */
const LOOK_SHOTS: number = 3;

export interface EdgeTesterDeps {
    openBrowser(): GameBrowser;
    ask(prompt: string, workDir: string, signal?: AbortSignal): Promise<string>;
    /** Downloads a page's script (default: fetch); tests replace it. */
    fetchText?(url: string): Promise<string>;
    /** Waits for the clock while a moment is filmed (default: a timer); tests replace it. */
    sleep?(ms: number): Promise<void>;
}

export interface EdgeTestOptions {
    game: GameDefinition;
    /** The version whose rules bring the game to where a case begins; none: the scripts play every tick. */
    profile?: Profile;
    customScript?: string;
    /** The run's folder: pictures, prompts, the report. */
    workDir: string;
    /** At most this many; none: as many as the trainer finds the game has (MAX_CASES at most). */
    cases?: number;
    maxSeconds?: number;
    seed?: number;
    note?: string;
    /** Faults of low severity are reported too; else none is: not judged a fault, not looked for again, not in the report. */
    low?: boolean;
    signal?: AbortSignal;
    onPhase?(text: string): void;
    onLog?(line: string): void;
    onProgress?(progress: RunProgress): void;
    onTick?(tick: TickEvent): void;
    /** The report so far, each time a case's result is in or changed. */
    onReport?(report: EdgeReport): void;
}

/** Runs what it is given, at most `width` at a time. */
class Lanes {
    private running: number = 0;
    private readonly waiting: Array<() => void> = [];

    constructor(private readonly width: number) {}

    async run<T>(work: () => Promise<T>): Promise<T> {
        if (this.running >= this.width) {
            await new Promise<void>((resolve: () => void): void => {
                this.waiting.push(resolve);
            });
        } else {
            this.running++;
        }
        try {
            return await work();
        } finally {
            // The place goes to the next one waiting, else it is free.
            const next: (() => void) | undefined = this.waiting.shift();
            if (next) {
                next();
            } else {
                this.running--;
            }
        }
    }
}

/** How a try is made, beside its case. */
interface TryOptions {
    /** What the trainer sees of the game's readings, gathered here. */
    samples?: unknown[];
    onInput?(input: DriveInput, watchError: string | undefined): void;
    /** No faster than the clock: its recording has every moment. */
    realTime?: boolean;
    /** The game times to be watched slowly, played below the clock's speed: the recording has more of them. */
    slowAt?(happenedAtMs: number | undefined): number[];
}

/** A case that did not happen on its first try, and why, for its script to be written again. */
interface Missed {
    edge: EdgeCase;
    tried: EdgeTry;
    problem: string;
}

/** What the page read gives: the game's raw input, the plan's `watch` beside it, and what either threw. */
interface Read {
    raw: unknown;
    watch: unknown;
    watchError?: string;
}

/** The raw input's page expression with `watch` read beside it: neither one's error costs the other its value. */
export function watchedRead(read: string | undefined, watch: string): string {
    const guarded: (name: string, expression: string) => string = (name: string, expression: string): string =>
        `try { const v = (${expression}); out.${name} = v === undefined ? null : v; } catch (e) { out.${name} = null; out.${name}Error = String(e && e.message || e).slice(0, 300); }`;
    return `(() => { const out = {}; ${read ? guarded("raw", read) : "out.raw = null;"} ${guarded("watch", watch)} return out; })()`;
}

function cut(value: unknown): unknown {
    const text: string | undefined = JSON.stringify(value);
    return text !== undefined && text.length > MAX_FACTS_CHARS ? `${text.slice(0, MAX_FACTS_CHARS)}…` : value;
}

function reason(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** What the plan of a kept test watches: a test of before each case said it keeps it there alone. */
function plannedWatch(workDir: string): string | undefined {
    try {
        const watch: unknown = (JSON.parse(readFileSync(path.join(workDir, "plan.json"), "utf-8")) as { watch?: unknown }).watch;
        return typeof watch === "string" && watch ? watch : undefined;
    } catch {
        return undefined; // no plan was kept
    }
}

export class EdgeTester {
    private readonly stages: ProgressStage[] = [
        { label: "Plays the game normally and looks at it", state: StageState.CURRENT },
        { label: "Works out the edge cases", state: StageState.TODO },
        { label: "Tries each in the game", state: StageState.TODO },
        { label: "Tries again those that missed", state: StageState.TODO },
        { label: "Looks for each fault a second time", state: StageState.TODO },
        { label: "Marks where each fault is", state: StageState.TODO },
    ];
    private stage: number = 0;
    private fraction: number | undefined;
    private played: number = 0;
    private round: number = 1;
    /** Results looked for, from the cases known of: those planned, those named, the normal play. */
    private expected: number = ROUND_CASES + 1;
    /** Each try's recording, until its faults are known. */
    private readonly videos: Map<EdgeTry, TryVideo> = new Map();
    /** The findings whose video skips, their try played faster than the clock. */
    private readonly tooFast: Set<EdgeFinding> = new Set();

    constructor(private readonly deps: EdgeTesterDeps) {}

    async test(options: EdgeTestOptions): Promise<EdgeReport> {
        const { game, workDir } = options;
        mkdirSync(workDir, { recursive: true });
        const log: (line: string) => void = (line: string): void => options.onLog?.(line);
        const maxSeconds: number = options.maxSeconds ?? Math.min(120, game.budgets.gameSeconds);
        const seed: number = options.seed ?? game.trainSeeds?.[0] ?? DEFAULT_SEED;
        const report: EdgeReport = { gameId: game.id, gameName: game.name, understood: "", results: [], untried: [] };
        const publish: () => void = (): void => {
            writeReport(workDir, report);
            this.tell(options, report);
            options.onReport?.(report);
        };
        const lanes: Lanes = new Lanes(JUDGES);
        const judging: Array<Promise<void>> = [];
        const pending: Map<string, EdgeCase> = new Map();
        /** Every round's cases. */
        const all: EdgePlan = { understood: "", cases: [], more: [] };
        try {
            // The game as it is played: what the trainer plans from, and what every other picture is compared with.
            this.enter(options, report, 0);
            options.onPhase?.("playing the game normally, to know how it looks");
            const files: Array<{ path: string; what: string }> = await this.code(options, log);
            const samples: unknown[] = [];
            // As long as any case: cut short, a game's own end screen would never be seen as it should be.
            const normal: EdgeCase = this.normalCase(options, seed, maxSeconds);
            const seen: EdgeTry = await this.attempt(options, normal, `cases/${NORMAL_ID}`, undefined, { samples });
            if (seen.error && seen.ticks.length === 0) {
                throw new Error(`the game could not be played: ${seen.error}`);
            }
            log(`  played ${seen.gameMs / 1000} s: ${seen.over ? "to its end" : "not over"}, ${seen.shots.length} pictures`);

            // Round after round: the trainer says itself how many cases the game has, and each round is planned from what
            // the ones before found. Asked for a number, it stops there.
            const most: number = options.cases ?? (game.online ? MAX_ONLINE_CASES : MAX_CASES);
            for (let round: number = 1; all.cases.length < most; round++) {
                this.round = round;
                this.enter(options, report, 1);
                options.onPhase?.(round === 1 ? "the trainer works out the edge cases (a few minutes)" : `the trainer works out more edge cases, from what it saw (round ${round})`);
                let plan: EdgePlan;
                try {
                    plan = await this.plan(options, files, seen, samples, maxSeconds, Math.min(ROUND_CASES, most - all.cases.length), all, report);
                } catch (err: unknown) {
                    if (round === 1 || options.signal?.aborted) {
                        throw err;
                    }
                    // What the rounds before found stands.
                    log(`  no further cases could be worked out: ${reason(err)}`);
                    break;
                }
                all.understood = all.understood || plan.understood;
                all.more = plan.more;
                all.cases.push(...plan.cases);
                writeFileSync(path.join(workDir, "plan.json"), JSON.stringify(all, null, 1));
                report.understood = all.understood;
                report.untried = [...plan.more];
                this.expected = 1 + Math.min(most, all.cases.length + plan.more.length);
                log(plan.cases.length ? `— round ${round}: ${plan.cases.length} edge cases${plan.more.length ? `, ${plan.more.length} more named` : ""}` : "— the trainer sees no further edge case");
                for (const c of plan.cases) {
                    pending.set(c.id, c);
                    log(`  ${c.title} (${c.area})`);
                }
                if (round === 1) {
                    judging.push(this.judge(options, lanes, report, publish, all, normal, seen, [], 1));
                }
                if (plan.cases.length === 0) {
                    break;
                }
                await this.check(options, plan, maxSeconds, seed, log);
                await this.tryRound(options, plan, maxSeconds, report, judging, log, (edge: EdgeCase, tried: EdgeTry, tries: number, impossible?: string): void => {
                    pending.delete(edge.id);
                    judging.push(this.judge(options, lanes, report, publish, all, edge, tried, seen.shots, tries, impossible));
                });
                if (plan.more.length === 0) {
                    break;
                }
            }

            this.enter(options, report, 4);
            await this.confirm(options, [normal, ...all.cases], report, publish, log);
            this.enter(options, report, 5);
            await this.spotAll(options, report, publish);
            this.stages[5].state = StageState.DONE;
        } catch (err: unknown) {
            if (!options.signal?.aborted) {
                throw err;
            }
            report.stopped = true;
        } finally {
            await Promise.allSettled(judging);
            [...this.videos.keys()].forEach((tried: EdgeTry): void => this.dropVideo(tried));
        }
        report.untried = [...[...pending.values()].map((c: EdgeCase): string => c.title), ...report.untried];
        this.fraction = undefined;
        publish();
        return report;
    }

    /** One round's cases in the game, then those that missed once more; each try that stands is handed to `judge`. */
    private async tryRound(
        options: EdgeTestOptions,
        plan: EdgePlan,
        maxSeconds: number,
        report: EdgeReport,
        judging: Array<Promise<void>>,
        log: (line: string) => void,
        judge: (edge: EdgeCase, tried: EdgeTry, tries: number, impossible?: string) => void
    ): Promise<void> {
        const missed: Missed[] = [];
        const first: Map<string, EdgeTry> = new Map();
        this.enter(options, report, 2);
        for (const [i, edge] of plan.cases.entries()) {
            this.stopped(options.signal);
            options.onPhase?.(`case ${i + 1} of ${plan.cases.length}${this.round > 1 ? `, round ${this.round}` : ""}: ${edge.title}`);
            const tried: EdgeTry = await this.attempt(options, edge, `cases/${edge.id}`, edge.watch);
            this.fraction = (i + 1) / plan.cases.length;
            this.tell(options, report);
            log(`  ${edge.title}: ${tried.happenedAtMs !== undefined ? `${tried.happened} at ${(tried.happenedAtMs / 1000).toFixed(1)} s` : tried.error ? `cut short (${tried.error})` : "did not happen"}`);
            first.set(edge.id, tried);
            if (tried.happenedAtMs === undefined) {
                missed.push({ edge, tried, problem: tried.error ?? "it never happened" });
            } else {
                judge(edge, tried, 1);
            }
        }

        // A script may say it happened when something else did (it meant to hit the rock and left the road): the judge
        // says so, and that case is written again as one that never said it.
        options.onPhase?.("the trainer looks at the pictures");
        await Promise.all(judging);
        this.enter(options, report, 3);
        for (const edge of plan.cases) {
            const judged: EdgeResult | undefined = report.results.find((r: EdgeResult): boolean => r.id === edge.id);
            const tried: EdgeTry | undefined = first.get(edge.id);
            if (judged?.verdict === EdgeVerdict.MISSED && tried) {
                missed.push({ edge, tried, problem: `the script said it happened, but it had not: ${judged.seen}` });
            }
        }
        if (missed.length > 0) {
            await this.tryAgain(options, plan, missed, maxSeconds, judge, log);
        }
        options.onPhase?.("the trainer looks at the last pictures");
        await Promise.all(judging);
    }

    // ---------- progress ----------

    private enter(options: EdgeTestOptions, report: EdgeReport, stage: number): void {
        this.stopped(options.signal);
        this.stages.forEach((s: ProgressStage, i: number): void => {
            s.state = i < stage ? StageState.DONE : i === stage ? StageState.CURRENT : StageState.TODO;
            if (this.round > 1 && i > 0 && i < 4) {
                s.detail = `round ${this.round}`;
            }
        });
        this.stage = stage;
        this.fraction = undefined;
        this.tell(options, report);
    }

    private tell(options: EdgeTestOptions, report: EdgeReport): void {
        const count: (v: EdgeVerdict) => number = (v: EdgeVerdict): number => report.results.filter((r: EdgeResult): boolean => r.verdict === v).length;
        options.onProgress?.({
            stages: this.stages.map((s: ProgressStage): ProgressStage => ({ ...s })),
            ...(this.fraction !== undefined ? { fraction: this.fraction } : {}),
            // The rounds go through the stages again: how far it is, is how many of the cases known of are judged.
            overall: this.stages[4].state === StageState.DONE ? 1 : this.stage === 4 ? 0.9 + 0.1 * (this.fraction ?? 0) : Math.min(0.9, (0.9 * report.results.length) / this.expected),
            results: report.results.length ? [`${report.results.length} judged`, `${count(EdgeVerdict.BUG)} with faults`, `${count(EdgeVerdict.OK)} right`] : [],
        });
    }

    private stopped(signal: AbortSignal | undefined): void {
        if (signal?.aborted) {
            throw new Error("stopped");
        }
    }

    // ---------- the plan ----------

    /** The page's own code, for the trainer to read; an app has none, and a page that gives none up is planned from what is seen. */
    private async code(options: EdgeTestOptions, log: (line: string) => void): Promise<Array<{ path: string; what: string }>> {
        if (androidPackageOf(options.game.url) !== undefined) {
            return [];
        }
        let browser: GameBrowser | undefined;
        try {
            browser = await this.opened(options, {
                url: options.game.url,
                adapters: [Adapter.PROBE],
                freezeClock: false,
                bootMs: PROBE_BOOT_MS,
                ...(options.game.viewport ? { viewport: options.game.viewport } : {}),
            });
            const probe: ProbeResult = await browser.probe();
            const shot: string | undefined = await browser.screenshot(options.workDir, "page").catch((): undefined => undefined);
            if (shot) {
                copyFileSync(shot, path.join(options.workDir, "screenshot.png"));
            }
            const files: Array<{ path: string; what: string }> = await collectPageCode(probe, options.game.url, options.workDir, this.deps.fetchText);
            return files.filter((f: { path: string }): boolean => f.path !== "./screenshot.png" || shot !== undefined);
        } catch (err: unknown) {
            log(`  the page's code could not be read (${reason(err)}): the cases come from the rules and the pictures`);
            return [];
        } finally {
            await browser?.close();
        }
    }

    /** A page opened in a browser of its own; one that does not open (a busy machine, a slow host) is tried once more. */
    private async opened(options: EdgeTestOptions, request: OpenRequest, onOpen?: (result: OpenResult) => void): Promise<GameBrowser> {
        for (let tries: number = 1; ; tries++) {
            const browser: GameBrowser = this.deps.openBrowser();
            try {
                const result: OpenResult = await browser.open(request);
                onOpen?.(result);
                return browser;
            } catch (err: unknown) {
                await browser.close();
                this.stopped(options.signal);
                if (tries >= OPEN_TRIES) {
                    throw err;
                }
            }
        }
    }

    private normalCase(options: EdgeTestOptions, seed: number, seconds: number): EdgeCase {
        const rules: boolean = Boolean(options.profile?.teacher);
        return {
            id: NORMAL_ID,
            title: "Played normally",
            area: EdgeArea.VISUAL,
            why: "What every other case is compared with.",
            how: rules ? "The game's own rules play it from the start, as a good player would." : "The game runs with no input.",
            expected: "The game plays as its instructions say.",
            look: "The game as it should look, whole and readable from the first picture to the last.",
            script: rules ? "function drive() { return null; }" : "function drive() { return { hold: [] }; }",
            seconds,
            seed,
        };
    }

    private async plan(options: EdgeTestOptions, files: Array<{ path: string; what: string }>, seen: EdgeTry, samples: unknown[], maxSeconds: number, cases: number, before: EdgePlan, report: EdgeReport): Promise<EdgePlan> {
        const { game, profile } = options;
        const again: boolean = before.cases.length > 0;
        const prompt: string = planPrompt({
            game,
            ...(profile ? { profile } : {}),
            files,
            shots: seen.shots,
            samples,
            cases,
            ...(options.cases === undefined ? {} : { exactly: true }),
            ...(again ? { before: { results: report.results.filter((r: EdgeResult): boolean => r.id !== NORMAL_ID), named: before.more, watch: before.cases[before.cases.length - 1].watch } } : {}),
            maxSeconds,
            tickMs: this.tickOf(profile),
            page: androidPackageOf(game.url) === undefined,
            ...(options.note ? { note: options.note } : {}),
        });
        let problem: string = "";
        for (let ask: number = 0; ; ask++) {
            try {
                return planOf(await this.ask(options, again ? `plan-${this.round}` : "plan", `${prompt}${problem}`), {
                    cases,
                    maxSeconds,
                    taken: [NORMAL_ID, ...before.cases.map((c: EdgeCase): string => c.id)],
                    noneIsFine: again,
                });
            } catch (err: unknown) {
                // One more ask, told what was wrong with the reply; a CLI that failed or ran out of time is not asked again.
                const badReply: boolean = err instanceof SyntaxError || (err instanceof TrainerError && err.message.startsWith("the reply"));
                if (!badReply || ask > 0) {
                    throw err;
                }
                problem = `\n\nYOUR LAST REPLY COULD NOT BE READ: ${reason(err)}. Reply again, with the JSON object only.`;
            }
        }
    }

    /** The plan before it costs a play each: `watch` read on the page, every script run on what it gave; what fails is written again once. */
    private async check(options: EdgeTestOptions, plan: EdgePlan, maxSeconds: number, seed: number, log: (line: string) => void): Promise<void> {
        let problem: string | undefined;
        let inputs: DriveInput[] = [];
        const look: () => Promise<void> = async (): Promise<void> => {
            const got: { inputs: DriveInput[]; watchError?: string } = await this.firstInputs(options, plan.watch, seed);
            inputs = got.inputs;
            problem = got.watchError;
        };
        options.onPhase?.("checking the scripts on the page");
        await look();
        const share: () => void = (): void => {
            for (const edge of plan.cases) {
                edge.watch = plan.watch;
            }
        };
        share();
        const failing: () => Array<{ edge: EdgeCase; problem: string }> = (): Array<{ edge: EdgeCase; problem: string }> =>
            plan.cases.flatMap((edge: EdgeCase): Array<{ edge: EdgeCase; problem: string }> => {
                try {
                    const script: DriveScript = new DriveScript(edge.script, seed);
                    inputs.forEach((i: DriveInput): Drive => script.drive(i));
                    return [];
                } catch (err: unknown) {
                    return [{ edge, problem: `it threw on the game's first ticks: ${reason(err)}` }];
                }
            });
        const broken: Array<{ edge: EdgeCase; problem: string }> = failing();
        if (!problem && broken.length === 0) {
            return;
        }
        log(`  ${[problem ? `the watch expression fails (${problem})` : "", broken.length ? `${broken.length} script(s) fail` : ""].filter(Boolean).join(", ")}: written again`);
        options.onPhase?.("the trainer corrects the scripts");
        const repair: Repair = repairOf(await this.ask(options, "correct", repairPrompt(plan, broken, problem, rawFormat(options.game))), maxSeconds);
        for (const { edge } of broken) {
            edge.script = repair.cases.get(edge.id)?.script ?? edge.script;
        }
        if (problem) {
            plan.watch = repair.watch ?? plan.watch;
            await look();
            if (problem) {
                log(`  the watch expression still fails (${problem}): tried without it`);
                delete plan.watch;
            }
            share();
        }
        for (const still of failing()) {
            log(`  ${still.edge.title}: ${still.problem}`);
        }
    }

    /** What a script is given on the first ticks of play, the rules playing. */
    private async firstInputs(options: EdgeTestOptions, watch: string | undefined, seed: number): Promise<{ inputs: DriveInput[]; watchError?: string }> {
        const inputs: DriveInput[] = [];
        let watchError: string | undefined;
        const edge: EdgeCase = { ...this.normalCase(options, seed, 1), afterSeconds: 0 };
        const tried: EdgeTry = await this.attempt(options, edge, undefined, watch, {
            onInput: (input: DriveInput, error: string | undefined): void => {
                inputs.push(input);
                watchError = watchError ?? error;
            },
        });
        if (inputs.length === 0) {
            throw new Error(`the game could not be opened to check the scripts: ${tried.error ?? "no tick was played"}`);
        }
        return { inputs, ...(watchError ? { watchError } : {}) };
    }

    // ---------- a try ----------

    private tickOf(profile: Profile | undefined): number {
        return profile ? pausedTickMs(profile) : DEFAULT_TICK_MS;
    }

    /**
     * One case in the game, from a fresh load: the script drives, or leaves a tick to the rules. Never throws for what
     * the game or the script did: the try says it (`error`). `dir`: where its pictures go, in the run's folder; none:
     * no picture is taken.
     */
    private async attempt(
        options: EdgeTestOptions,
        edge: EdgeCase,
        dir: string | undefined,
        watch: string | undefined,
        how: TryOptions = {}
    ): Promise<EdgeTry> {
        const { game, profile } = options;
        const { samples } = how;
        const seed: number = edge.seed ?? options.seed ?? game.trainSeeds?.[0] ?? DEFAULT_SEED;
        const ids: string[] = (profile?.actions ?? []).map((a: GameAction): string => a.id);
        const tickMs: number = edge.tickMs ?? this.tickOf(profile);
        const out: EdgeTry = { gameMs: 0, over: false, shots: [], ticks: [], pageErrors: [] };
        const folder: string | undefined = dir ? path.join(options.workDir, dir) : undefined;
        if (folder) {
            mkdirSync(folder, { recursive: true });
        }
        const episode: number = ++this.played;
        const noteError: (error: string | undefined) => void = (error: string | undefined): void => {
            if (error && !error.startsWith(CLOCK_SHORT) && !out.pageErrors.includes(error) && out.pageErrors.length < MAX_PAGE_ERRORS) {
                out.pageErrors.push(error);
            }
        };
        let browser: GameBrowser | undefined;
        let recording: boolean = false;
        // A page's files come in real time while its game time runs faster: a picture waits for them. An Android game has its own.
        const loadsInRealTime: boolean = openRequest(game, { seed }).android === undefined;
        const marks: Mark[] = [];
        const shoot: (label: string) => Promise<void> = async (label: string): Promise<void> => {
            if (!browser || !folder || !dir || out.shots.length >= MAX_SHOTS) {
                return;
            }
            if (loadsInRealTime && !game.online) {
                await browser.step({ settle: true, observe: false }).catch((): undefined => undefined);
            }
            const file: string | undefined = await browser.screenshot(folder, `shot-${out.shots.length + 1}`).catch((): undefined => undefined);
            if (file) {
                out.shots.push({ file: `${dir}/${path.basename(file)}`, gameMs: out.gameMs, label });
            }
        };
        try {
            const script: DriveScript = new DriveScript(edge.script, seed);
            const extractor: Extractor | undefined = profile ? new Extractor(profile.extractor, seed) : undefined;
            const teacher: Teacher | undefined = profile?.teacher ? new Teacher(profile.teacher, ids) : undefined;
            const askWhen: Predicate | undefined = profile?.askWhen ? new Predicate(profile.askWhen, ["state"], seed) : undefined;
            const asks: (state: unknown) => boolean = (state: unknown): boolean => {
                try {
                    return askWhen ? askWhen.test(state) : true;
                } catch {
                    return true; // an expression that fails asks
                }
            };
            const base: OpenRequest = openRequest(game, { seed, ...(options.customScript ? { customScript: options.customScript } : {}) });
            const watched: boolean = watch !== undefined && !base.android;
            browser = await this.opened(
                options,
                {
                    ...base,
                    ...(edge.viewport && !base.android ? { viewport: edge.viewport } : {}),
                    ...(watched ? { read: watchedRead(base.read, watch as string) } : {}),
                },
                (result: OpenResult): void => noteError(result.pageError)
            );
            for (const s of inputSteps(game.start)) {
                this.stopped(options.signal);
                noteError((await browser.step(s)).pageError);
            }
            if (folder) {
                // Filmed for its faults to be watched; it also sends the live view its frames. Without it the try goes on.
                recording = await browser.startRecording(folder).then(
                    (): boolean => true,
                    (): boolean => false
                );
            }
            await shoot("play begins");

            const resumes: Resumes = new Resumes(game);
            const every: number = Math.max(4_000, (edge.seconds * 1_000) / 5);
            const due: Array<{ ms: number; label: string }> = [];
            const startedAt: number = Date.now();
            /** A match on a server: its game time is the time that has passed, a tick what is left of it. */
            const online: boolean = game.online === true;
            let paced: { wallMs: number; gameMs: number } = { wallMs: startedAt, gameMs: 0 };
            let nextShot: number = every;
            let endMs: number = edge.seconds * 1_000;
            let last: string | undefined;
            let pointerHeld: boolean = false;
            let still: { text: string; since: number } = { text: "", since: 0 };
            let sampled: number = 0;
            while (out.gameMs < endMs) {
                this.stopped(options.signal);
                if (online) {
                    out.gameMs = Date.now() - startedAt;
                }
                const slow: boolean = !online && recording && how.slowAt?.(out.happenedAtMs).some((at: number): boolean => out.gameMs >= at - SLOW_BEFORE_MS && out.gameMs <= at + SLOW_AFTER_MS) === true;
                if (slow || (how.realTime && !online)) {
                    const dueAt: number = paced.wallMs + (out.gameMs - paced.gameMs) / (slow ? SLOW_PACE : 1);
                    await (this.deps.sleep ?? sleep)(Math.max(0, dueAt - Date.now()));
                }
                paced = { wallMs: Date.now(), gameMs: out.gameMs };
                const got: StepResult = await browser.step({});
                marks.push({ wallMs: Date.now(), gameMs: out.gameMs });
                noteError(got.pageError);
                const read: Read = watched ? ((got.raw ?? { raw: null, watch: null }) as Read) : { raw: got.raw, watch: null };
                const text: string = JSON.stringify([read.raw, read.watch]) ?? "";
                if (text !== still.text) {
                    still = { text, since: out.gameMs };
                } else if (out.gameMs - still.since >= STILL_MS) {
                    out.stillMs = Math.max(out.stillMs ?? 0, out.gameMs - still.since);
                }
                if (got.score?.over && !out.over) {
                    out.over = true;
                    await shoot("the game says it is over");
                }
                const resume: StepRequest[] = resumes.stepsAfter(got.score, pointerHeld);
                if (resume.length > 0) {
                    for (const s of resume) {
                        noteError((await browser.step(s)).pageError);
                        out.gameMs = online ? Date.now() - startedAt : out.gameMs + (s.advanceMs ?? 0);
                    }
                    pointerHeld = false;
                    last = undefined;
                    continue;
                }

                // What the game's own rules would do, as a play does it: asked where `askWhen` says so, each answer sends its
                // click again, and a frame not asked about or not read keeps the last decision (the idle action before one).
                let state: unknown = null;
                let answered: boolean = false;
                let action: GameAction | undefined = profile?.actions.find((a: GameAction): boolean => a.id === last) ?? profile?.actions[0];
                if (extractor) {
                    try {
                        state = guardState(extractor.extract(read.raw, { lagMs: 0, nowMs: out.gameMs }), ids).state;
                        const p: Record<string, number> | undefined = last === undefined || asks(state) ? teacher?.label(state) : undefined;
                        if (p) {
                            const choice: string = ids.reduce((best: string, id: string): string => (p[id] > p[best] ? id : best), ids[0]);
                            action = profile?.actions.find((a: GameAction): boolean => a.id === choice) ?? action;
                            answered = true;
                        }
                    } catch {
                        // the last decision stands
                    }
                }
                const input: DriveInput = {
                    ms: out.gameMs,
                    raw: read.raw ?? null,
                    watch: read.watch ?? null,
                    state,
                    score: got.score ?? null,
                    rules: teacher && action ? { action: action.id, keys: action.keys ?? [] } : null,
                    happenedAt: out.happenedAtMs ?? null,
                };
                how.onInput?.(input, read.watchError);
                if (samples && samples.length < 8 && out.gameMs >= sampled) {
                    samples.push({ ms: out.gameMs, raw: cut(read.raw), state, score: got.score ?? null });
                    sampled = out.gameMs + (edge.seconds * 1_000) / 8;
                }
                const drive: Drive = script.drive(input);
                if (drive.happened && out.happenedAtMs === undefined) {
                    out.happenedAtMs = out.gameMs;
                    out.happened = drive.happened;
                    await shoot(`it happened: ${drive.happened}`);
                    due.push(...SHOTS_AFTER_MS.map((ms: number): { ms: number; label: string } => ({ ms: out.gameMs + ms, label: `${ms} ms after it happened` })));
                    endMs = Math.min(endMs, out.gameMs + (edge.afterSeconds ?? 0) * 1_000);
                } else if (drive.shot) {
                    await shoot(drive.shot);
                } else if (due.length > 0 && out.gameMs >= due[0].ms) {
                    await shoot((due.shift() as { label: string }).label);
                } else if (out.gameMs >= nextShot) {
                    // The way there is looked at too; the last places are kept for the moment itself.
                    if (out.shots.length < MAX_SHOTS - 4) {
                        await shoot("on the way");
                    }
                    nextShot += every;
                }
                const own: StepRequest = drive.rules && teacher ? { ...actionInput(action, answered, state), ...(drive.input.press ? { press: drive.input.press } : {}) } : { hold: [], ...drive.input };
                last = drive.rules && teacher ? action?.id : undefined;
                const other: string | undefined = otherInput(own);
                out.ticks.push({
                    ms: out.gameMs,
                    ...(own.hold?.length ? { hold: own.hold } : {}),
                    ...(other ? { input: other } : {}),
                    ...(drive.note ? { note: drive.note } : {}),
                    facts: cut(read.watch ?? (state === null ? read.raw : state)),
                    ...(got.score ? { score: got.score } : {}),
                });
                options.onTick?.({
                    t: out.ticks.length,
                    gameMs: out.gameMs,
                    state: read.watch ?? state ?? read.raw,
                    choice: drive.note ?? ([...(own.hold ?? []), ...(own.press ?? [])].join(" + ") || "nothing held"),
                    asked: true,
                    ...(got.score?.score !== undefined ? { score: got.score.score } : {}),
                    episode,
                    decisions: out.ticks.length,
                    speed: Math.round((100 * out.gameMs) / Math.max(1, Date.now() - startedAt)) / 100,
                });
                if (out.over && !edge.afterOver) {
                    // The script has seen the end (it may be what it was after); nothing more is sent.
                    break;
                }
                const pointing: boolean = own.pointer !== undefined && own.pointer !== false;
                noteError((await browser.step({ ...own, ...(pointerHeld && !pointing ? { pointer: false } : {}), advanceMs: online ? Math.max(0, out.gameMs + tickMs - (Date.now() - startedAt)) : tickMs, observe: false })).pageError);
                pointerHeld = pointing;
                out.gameMs = online ? Date.now() - startedAt : out.gameMs + tickMs;
                if (drive.done) {
                    break;
                }
            }
            if (out.over && !edge.afterOver) {
                noteError((await browser.step({ hold: [], ...(pointerHeld ? { pointer: false } : {}), advanceMs: OVER_MS, observe: false })).pageError);
                out.gameMs += OVER_MS;
            }
            marks.push({ wallMs: Date.now(), gameMs: out.gameMs });
            await shoot("the end of the try");
        } catch (err: unknown) {
            if (options.signal?.aborted) {
                throw err;
            }
            out.error = reason(err);
            await shoot("where it was cut short");
        } finally {
            if (recording) {
                await this.keepVideo(browser as GameBrowser, out, marks);
            }
            await browser?.close();
        }
        if (folder) {
            writeFileSync(path.join(folder, "try.json"), JSON.stringify({ case: edge, ...out }, null, 1));
        }
        return out;
    }

    // ---------- a fault's video ----------

    /** Ends a try's recording and keeps it, the marks on its own clock; one with no start named is no use. */
    private async keepVideo(browser: GameBrowser, tried: EdgeTry, marks: Mark[]): Promise<void> {
        const stopped: RecordingStopped = await browser.stopRecording().catch((): RecordingStopped => ({}));
        const { filePath, startedAt } = stopped;
        if (filePath && startedAt !== undefined && marks.length > 1) {
            this.videos.set(tried, { file: filePath, marks: marks.map((m: Mark): Mark => ({ ...m, wallMs: Math.max(0, m.wallMs - startedAt) })) });
        } else if (filePath) {
            rmSync(filePath, { force: true });
        }
    }

    /** A try's recording is let go once its faults are cut from it: one that a clip still is a part of stays. */
    private dropVideo(tried: EdgeTry, clips: Array<EdgeClip | undefined> = []): void {
        const video: TryVideo | undefined = this.videos.get(tried);
        this.videos.delete(tried);
        if (video && !clips.some((c: EdgeClip | undefined): boolean => c?.part !== undefined)) {
            rmSync(video.file, { force: true });
        }
    }

    /** When a finding shows, in the game time of the try it was found on. */
    private momentOf(f: EdgeFinding, shots: EdgeShot[], happenedAtMs: number | undefined): number {
        return shots.find((s: EdgeShot): boolean => s.file === f.shot)?.gameMs ?? happenedAtMs ?? 0;
    }

    /** When the findings show on another try of the case: as long after it happened as on the one they were found on. */
    private momentsOn(result: EdgeResult, findings: EdgeFinding[]): (happenedAtMs: number | undefined) => number[] {
        const at: number[] = findings.map((f: EdgeFinding): number => this.momentOf(f, result.shots, result.happenedAtMs));
        return (happenedAtMs: number | undefined): number[] => {
            const moved: number = happenedAtMs !== undefined && result.happenedAtMs !== undefined ? happenedAtMs - result.happenedAtMs : 0;
            return at.map((ms: number): number => Math.max(0, ms + moved));
        };
    }

    /** Each finding's seconds, cut from the recording of the try it was found on. Never throws: a fault without a video is still one. */
    private async film(options: EdgeTestOptions, tried: EdgeTry, findings: EdgeFinding[]): Promise<void> {
        const video: TryVideo | undefined = this.videos.get(tried);
        if (video) {
            for (const [i, f] of findings.entries()) {
                const clip: EdgeClip | undefined = await cutClip(video, this.momentOf(f, tried.shots, tried.happenedAtMs), `fault-${i + 1}`, options.workDir).catch((): undefined => undefined);
                if (clip) {
                    f.clip = clip;
                    const at: number = this.momentOf(f, tried.shots, tried.happenedAtMs);
                    const { fromMs, toMs } = clipWindow(at, tried.gameMs);
                    if (isChoppy(video, fromMs, toMs)) {
                        this.tooFast.add(f);
                    }
                }
            }
        }
        this.dropVideo(
            tried,
            findings.map((f: EdgeFinding): EdgeClip | undefined => f.clip)
        );
    }

    /**
     * The findings' seconds from a later try of the same case, played no faster than the clock: for one never filmed, or
     * filmed on a try the game ran through too fast to follow. The moment is as long after it happened as on the first try.
     */
    private async filmLater(options: EdgeTestOptions, result: EdgeResult, tried: EdgeTry, wanted: EdgeFinding[]): Promise<number> {
        const video: TryVideo | undefined = this.videos.get(tried);
        let filmed: number = 0;
        const clips: EdgeClip[] = [];
        if (video) {
            for (const f of wanted) {
                const [at]: number[] = this.momentsOn(result, [f])(tried.happenedAtMs);
                const clip: EdgeClip | undefined = await cutClip(video, at, `fault-${result.findings.indexOf(f) + 1}`, options.workDir).catch((): undefined => undefined);
                if (clip) {
                    f.clip = { ...clip, later: true };
                    clips.push(clip);
                    filmed++;
                }
            }
        }
        this.dropVideo(tried, clips);
        return filmed;
    }

    /**
     * Videos for the faults of a report made before they were kept (or without them): each case with one is played again
     * from what its folder kept, and filmed. No trainer is asked, and no verdict changes. `again`: those filmed before too.
     */
    async filmReport(options: EdgeTestOptions, report: EdgeReport, onFilmed?: (report: EdgeReport) => void, again: boolean = false): Promise<number> {
        const worth: (f: EdgeFinding) => boolean = (f: EdgeFinding): boolean => (again || !f.clip) && (options.low === true || f.severity !== Severity.LOW);
        const due: EdgeResult[] = report.results.filter((r: EdgeResult): boolean => r.findings.some(worth));
        let filmed: number = 0;
        for (const [i, result] of due.entries()) {
            this.stopped(options.signal);
            // The folder of the try that was judged: its pictures' own.
            const dir: string = path.posix.dirname(result.shots[0]?.file ?? `cases/${result.id}/none`);
            options.onPhase?.(`filming ${i + 1} of ${due.length}: ${result.title}`);
            let edge: EdgeCase;
            try {
                edge = (JSON.parse(readFileSync(path.join(options.workDir, dir, "try.json"), "utf-8")) as { case: EdgeCase }).case;
            } catch {
                options.onLog?.(`  ${result.title}: what was tried is not kept`);
                continue;
            }
            const tried: EdgeTry = await this.attempt(options, edge, `cases/${result.id}/film`, edge.watch ?? plannedWatch(options.workDir), { realTime: true, slowAt: this.momentsOn(result, result.findings.filter(worth)) });
            if (result.happenedAtMs !== undefined && tried.happenedAtMs === undefined) {
                options.onLog?.(`  ${result.title}: it did not happen this time${tried.error ? ` (${tried.error})` : ""}`);
                this.dropVideo(tried);
                continue;
            }
            const now: number = await this.filmLater(options, result, tried, result.findings.filter(worth));
            filmed += now;
            options.onLog?.(`  ${result.title}: ${now} filmed`);
            if (now > 0) {
                writeReport(options.workDir, report);
                onFilmed?.(report);
            }
        }
        return filmed;
    }

    /** The cases that did not happen, their scripts written again from what they did, and tried once more. */
    private async tryAgain(
        options: EdgeTestOptions,
        plan: EdgePlan,
        missed: Missed[],
        maxSeconds: number,
        judge: (edge: EdgeCase, tried: EdgeTry, tries: number, impossible?: string) => void,
        log: (line: string) => void
    ): Promise<void> {
        options.onPhase?.(`the trainer writes again the ${missed.length} that missed`);
        let repair: Repair = { cases: new Map() };
        try {
            repair = repairOf(
                await this.ask(
                    options,
                    "again",
                    repairPrompt(
                        plan,
                        missed,
                        undefined,
                        rawFormat(options.game)
                    )
                ),
                maxSeconds
            );
        } catch (err: unknown) {
            this.stopped(options.signal);
            log(`  the scripts could not be written again (${reason(err)}): judged on their first try`);
        }
        for (const [i, { edge, tried }] of missed.entries()) {
            this.stopped(options.signal);
            const next: { script?: string; seconds?: number; impossible?: string } | undefined = repair.cases.get(edge.id);
            if (!next?.script || (next.impossible && next.script === edge.script)) {
                judge(edge, tried, 1, next?.impossible);
                continue;
            }
            edge.script = next.script;
            edge.seconds = next.seconds ?? edge.seconds;
            options.onPhase?.(`again, ${i + 1} of ${missed.length}: ${edge.title}`);
            const second: EdgeTry = await this.attempt(options, edge, `cases/${edge.id}/again`, edge.watch);
            this.fraction = (i + 1) / missed.length;
            log(`  again, ${edge.title}: ${second.happenedAtMs !== undefined ? `${second.happened} at ${(second.happenedAtMs / 1000).toFixed(1)} s` : (second.error ?? "did not happen")}`);
            judge(edge, second, 2, next.impossible);
        }
    }

    // ---------- the judgement ----------

    /** A try judged, its result in the report; never throws: a judgement that failed is a result saying so. */
    private judge(
        options: EdgeTestOptions,
        lanes: Lanes,
        report: EdgeReport,
        publish: () => void,
        plan: EdgePlan,
        edge: EdgeCase,
        tried: EdgeTry,
        normal: EdgeShot[],
        tries: number,
        impossible?: string
    ): Promise<void> {
        return lanes.run(async (): Promise<void> => {
            let judged: Judgement;
            try {
                this.stopped(options.signal);
                judged = judgementOf(
                    await this.ask(
                        options,
                        `judge-${edge.id}`,
                        judgePrompt({
                            game: options.game,
                            understood: plan.understood,
                            edge,
                            tried,
                            normal: spread(normal, NORMAL_SHOTS),
                            ...(impossible ? { impossible } : {}),
                            ...(options.note ? { note: options.note } : {}),
                            low: options.low === true,
                        })
                    ),
                    tried.shots
                );
                if (!options.low) {
                    judged = withoutLow(judged);
                }
                if (tried.error && tried.happenedAtMs === undefined && judged.findings.length === 0) {
                    judged = { ...judged, verdict: EdgeVerdict.FAILED, seen: `${judged.seen} (cut short: ${tried.error})` };
                }
            } catch (err: unknown) {
                judged = { verdict: EdgeVerdict.FAILED, seen: `not judged: ${options.signal?.aborted ? "stopped" : reason(err)}`, findings: [] };
            }
            // What the page's own code threw is a finding whatever the judge made of it.
            if (tried.pageErrors.length > 0 && !judged.findings.some((f: EdgeFinding): boolean => f.kind === FindingKind.ERROR)) {
                judged.findings.push({ kind: FindingKind.ERROR, severity: Severity.MEDIUM, what: `The page's own code threw: ${tried.pageErrors.join(" | ")}`, expected: "No error." });
                judged.verdict = EdgeVerdict.BUG;
            }
            await this.film(options, tried, judged.findings);
            // A second try's judgement takes the first one's place.
            report.results = report.results.filter((r: EdgeResult): boolean => r.id !== edge.id);
            report.results.push({
                id: edge.id,
                title: edge.title,
                area: edge.area,
                why: edge.why,
                how: edge.how,
                expected: edge.expected,
                ...judged,
                shots: tried.shots,
                ...(tried.happenedAtMs !== undefined ? { happenedAtMs: tried.happenedAtMs } : {}),
                tries,
                seed: edge.seed ?? options.seed ?? options.game.trainSeeds?.[0] ?? DEFAULT_SEED,
            });
            const order: string[] = [NORMAL_ID, ...plan.cases.map((c: EdgeCase): string => c.id)];
            report.results.sort((a: EdgeResult, b: EdgeResult): number => order.indexOf(a.id) - order.indexOf(b.id));
            options.onLog?.(`  ${edge.title}: ${judged.verdict} — ${judged.seen}${judged.findings.map((f: EdgeFinding): string => `\n    ✗ ${f.what}`).join("")}`);
            publish();
        });
    }

    /** Each case with a fault is tried once more: what shows again is the game's, not that one run's. */
    private async confirm(options: EdgeTestOptions, cases: EdgeCase[], report: EdgeReport, publish: () => void, log: (line: string) => void): Promise<void> {
        const faulty: EdgeResult[] = report.results.filter((r: EdgeResult): boolean => r.findings.length > 0);
        for (const [i, result] of faulty.entries()) {
            this.stopped(options.signal);
            const edge: EdgeCase | undefined = cases.find((c: EdgeCase): boolean => c.id === result.id);
            if (!edge) {
                continue;
            }
            options.onPhase?.(`looking for a fault a second time, ${i + 1} of ${faulty.length}: ${result.title}`);
            const second: EdgeTry = await this.attempt(options, edge, `cases/${edge.id}/second`, edge.watch, { realTime: result.findings.some((f: EdgeFinding): boolean => this.tooFast.has(f)), slowAt: this.momentsOn(result, result.findings) });
            const video: TryVideo | undefined = this.videos.get(second);
            result.tries++;
            try {
                const again: Array<boolean | undefined> = againOf(
                    await this.ask(options, `second-${edge.id}`, againPrompt(options.game, result.title, result.findings, result.shots, second)),
                    result.findings.length
                );
                result.findings.forEach((f: EdgeFinding, n: number): void => {
                    if (again[n] !== undefined) {
                        f.again = again[n];
                    }
                });
                // Seen again, and its moment played slowly: a better one to watch than the first.
                const better: EdgeFinding[] = result.findings.filter((_: EdgeFinding, n: number): boolean => again[n] === true);
                if (video && better.length > 0) {
                    await this.filmLater(options, result, second, better);
                }
                log(`  ${result.title}: ${again.filter((a: boolean | undefined): boolean => a === true).length} of ${result.findings.length} seen again`);
            } catch (err: unknown) {
                this.stopped(options.signal);
                log(`  ${result.title}: the second try could not be judged (${reason(err)})`);
            }
            this.dropVideo(second);
            this.fraction = (i + 1) / faulty.length;
            publish();
        }
    }

    // ---------- where a fault is ----------

    /** The place of every fault that has none yet, in its picture and in its video; how many were found. */
    async spotAll(options: EdgeTestOptions, report: EdgeReport, onSpotted?: (report: EdgeReport) => void): Promise<number> {
        const lanes: Lanes = new Lanes(JUDGES);
        const due: Array<{ result: EdgeResult; f: EdgeFinding }> = report.results.flatMap((result: EdgeResult): Array<{ result: EdgeResult; f: EdgeFinding }> =>
            result.findings.filter((f: EdgeFinding): boolean => (!f.spot || (f.clip !== undefined && !f.clip.part && !f.clip.spot)) && (options.low === true || f.severity !== Severity.LOW)).map((f: EdgeFinding): { result: EdgeResult; f: EdgeFinding } => ({ result, f }))
        );
        let done: number = 0;
        let found: number = 0;
        await Promise.all(
            due.map((one: { result: EdgeResult; f: EdgeFinding }): Promise<void> =>
                lanes.run(async (): Promise<void> => {
                    if (options.signal?.aborted) {
                        return;
                    }
                    options.onPhase?.(`marking where the faults are, ${done + 1} of ${due.length}: ${one.result.title}`);
                    try {
                        if (await this.spot(options, one.result, one.f)) {
                            found++;
                        }
                    } catch (err: unknown) {
                        // A fault without its place marked is still one.
                        options.onLog?.(`  ${one.result.title}: where it is could not be told (${reason(err)})`);
                    }
                    done++;
                    this.fraction = done / due.length;
                    writeReport(options.workDir, report);
                    onSpotted?.(report);
                })
            )
        );
        return found;
    }

    /** Where one fault is: the picture in which it is plainest, its place there, and its own frame of the video. */
    private async spot(options: EdgeTestOptions, result: EdgeResult, f: EdgeFinding): Promise<boolean> {
        const name: string = `spot-${result.id}-${result.findings.indexOf(f) + 1}`;
        const folder: string = path.join(options.workDir, name);
        mkdirSync(folder, { recursive: true });
        try {
            const at: number = this.momentOf(f, result.shots, result.happenedAtMs);
            const shots: EdgeShot[] = [...result.shots].sort((a: EdgeShot, b: EdgeShot): number => (a.file === f.shot ? -1 : b.file === f.shot ? 1 : Math.abs(a.gameMs - at) - Math.abs(b.gameMs - at))).slice(0, LOOK_SHOTS + 1);
            const pictures: LookedAt[] = [];
            const shown: EdgeShot[] = [];
            for (const [i, s] of shots.entries()) {
                const copy: string = `picture-${i + 1}.png`;
                const small: boolean = await stillOf(path.join(options.workDir, s.file), path.join(folder, copy));
                const file: string = small ? `${name}/${copy}` : s.file;
                const size: { width: number; height: number } | undefined = pngSize(path.join(options.workDir, file));
                if (size) {
                    pictures.push({ file, ...size, says: s.label });
                    shown.push(s);
                }
            }
            const clip: EdgeClip | undefined = f.clip?.part ? undefined : f.clip;
            const frames: LookedAt[] = [];
            const seconds: number[] = [];
            for (const second of clip ? LOOK_AT_S.map((from: number): number => Math.round((clip.momentAt + from) * 100) / 100) : []) {
                const file: string = `${name}/frame-${String(frames.length + 1).padStart(2, "0")}.png`;
                if (second >= 0 && second < (clip as EdgeClip).seconds && (await stillOf(path.join(options.workDir, (clip as EdgeClip).file), path.join(options.workDir, file), second))) {
                    const size: { width: number; height: number } | undefined = pngSize(path.join(options.workDir, file));
                    if (size) {
                        frames.push({ file, ...size, says: `second ${second.toFixed(1)}` });
                        seconds.push(second);
                    }
                }
            }
            if (pictures.length === 0) {
                return false;
            }
            const { picture, frame } = spotOf(await this.ask(options, name, spotPrompt(options.game, result.title, f, pictures, frames)), pictures, frames);
            if (picture) {
                f.shot = shown[picture.index].file;
                f.spot = picture.spot;
            }
            if (clip && frame) {
                clip.momentAt = seconds[frame.index];
                clip.spot = frame.spot;
            }
            return picture !== undefined;
        } finally {
            rmSync(folder, { recursive: true, force: true });
        }
    }

    /** Asks the trainer, the prompt kept beside the run under `name`. */
    private ask(options: EdgeTestOptions, name: string, prompt: string): Promise<string> {
        mkdirSync(path.join(options.workDir, "prompts"), { recursive: true });
        writeFileSync(path.join(options.workDir, "prompts", `${name}.md`), prompt);
        return this.deps.ask(prompt, options.workDir, options.signal);
    }
}

/** A PNG's width and height, from its first bytes; none: it is not one. */
export function pngSize(file: string): { width: number; height: number } | undefined {
    const head: Buffer = existsSync(file) ? readFileSync(file).subarray(0, 24) : Buffer.alloc(0);
    return head.length === 24 && head.toString("latin1", 1, 4) === "PNG" ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) } : undefined;
}

/** At most `count` of them, from the first to the last, evenly apart. */
function spread(shots: EdgeShot[], count: number): EdgeShot[] {
    return shots.length <= count ? shots : Array.from({ length: count }, (_: unknown, i: number): EdgeShot => shots[Math.round((i * (shots.length - 1)) / (count - 1))]);
}
