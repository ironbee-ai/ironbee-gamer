#!/usr/bin/env node
/**
 * The `ibgamer` CLI: play a game from the library, train its profile, manage
 * the library, or open the web UI.
 *
 * Configuration comes from the environment (and a `.env` in the working
 * directory); flags override it per command.
 */

import { GamerConfig, layaVenvPython, loadConfig, loadDotEnv } from "../config/config";
import { DevtoolsClient, GameBrowser } from "../devtools/client";
import { DaemonHandle, ensureDaemon, freePort } from "../devtools/daemon";
import { AndroidGame } from "../device/android-game";
import { ApkInfo, readApk, runsOn } from "../device/apk";
import { avdHome, ensureGameAvd, GAME_AVD, hostAbi, MadeAvd, pickImage, SystemImage, systemImages } from "../device/avd";
import { bootEmulator, RunningEmulator, runningEmulators, stopEmulator } from "../device/emulator";
import { DeviceHost } from "../device/host";
import { AndroidSdk, findSdk, requireSdk } from "../device/sdk";
import { GameRouter } from "../device/router";
import { ScoreReaderWriter, WrittenScore } from "../reader/score-reader";
import { Adapter, androidPackageOf, ProbeResult } from "../devtools/protocol";
import { createEngine, DecisionEngine, EngineHealth, EngineKind } from "../engine";
import { LIVE_LATENCY, liveFloorMs, offeredConfig, pausedTickMs, playConfigs } from "../game/configs";
import { GameDefinition, Perception, PlanConfig, PlayConfig, Profile, ProfileResults } from "../game/types";
import { MAX_EPISODES, validateGame } from "../game/validate";
import { fetchIndex, hfSource } from "../hf-library/client";
import { localState, PullPhase, PullProgress, pullGame } from "../hf-library/pull";
import { pushGames } from "../hf-library/push";
import { HfGame, HfIndex, HfSource } from "../hf-library/types";
import { CheckGame, checkPlay, CheckReport, Divergence, LIVE_GAMES_PER_SEED, PAUSED_GAMES_PER_SEED, Verdict } from "../improve/check";
import { ImproveEngines, ImproveResult, Improver, nothingToCheck } from "../improve/improve";
import { defaultBuiltInDir, GameSummary, Library, ProfileSummary } from "../library/store";
import { DecisionRecord, EpisodeResult, Pace, PlayResult, TickEvent } from "../play/player";
import { Distiller, DistillOptions, DistillResult, TeacherKind } from "../distill/distiller";
import { RulesTeacher } from "../distill/teacher";
import { askTrainer, trainerHealth } from "../train/trainer-cli";
import { FoundStart, StartFinder } from "../reader/start-finder";
import { MAX_USER_NOTE_CHARS } from "../train/prompts";
import { checkpointFor, checkpointProfileVersion, checkpointsToServe, currentCheckpoints, LayaServers, LayaSetup } from "../distill/laya-play";
import { checkLayaPython, LayaCheckpoint, layaCheckpoints, layaPortLockFile, layaScriptsDir, LayaServerHandle, refuseHeldLayaPort, startLayaServer } from "../distill/laya-runtime";
import { EdgeTester, EdgeTestOptions } from "../edge/edge-tester";
import { MAX_CASE_SECONDS, MAX_CASES } from "../edge/prompts";
import { REPORT_FILE, VERDICT_WORDS } from "../edge/report";
import { readTestSettings } from "../config/settings";
import { EdgeReport, EdgeResult, EdgeVerdict } from "../edge/types";
import { DecisionLog } from "../run/decision-log";
import { checkReplay, CheckResult } from "../run/check";
import { measureVersion } from "../run/measure";
import { customScriptOf, playGame } from "../run/play";
import { RunKind, RunRecord, RunStatus, RunStore } from "../run/runs";
import { startUiServer, UiServerHandle } from "../server/ui-server";
import { gameLooks } from "../train/ready";
import { trainFor, TrainForResult } from "../train/train-for";
import { Decider, Trainer, TrainOptions, TrainResult } from "../train/trainer";

import { ChildProcess, spawn } from "child_process";
import { randomUUID } from "crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";

import { Command, InvalidArgumentError } from "commander";

/** A whole number written as one (digits, a sign): not blank — Number("") is 0 —, no fraction, exponent or hex. */
function int(name: string, min: number, max: number): (value: string) => number {
    return (value: string): number => {
        const n: number = /^[+-]?\d+$/.test(value.trim()) ? Number(value) : NaN;
        if (!Number.isInteger(n) || n < min || n > max) {
            throw new InvalidArgumentError(`${name} must be a whole number in [${min}, ${max}]`);
        }
        return n;
    };
}

/** A number, a fraction too: above 0, or 0 and up when `zero` is allowed. */
function amount(name: string, zero: boolean = false): (value: string) => number {
    return (value: string): number => {
        const n: number = value.trim() === "" ? NaN : Number(value);
        if (!Number.isFinite(n) || n < 0 || (n === 0 && !zero)) {
            throw new InvalidArgumentError(`${name} must be a number ${zero ? "of 0 or more" : "above 0"}`);
        }
        return n;
    };
}

/** A training's notes for the trainer: trimmed, at most MAX_USER_NOTE_CHARS. */
function noteText(value: string): string {
    const note: string = value.trim();
    if (note.length > MAX_USER_NOTE_CHARS) {
        throw new InvalidArgumentError(`at most ${MAX_USER_NOTE_CHARS} characters (it goes into every prompt of the training)`);
    }
    return note;
}

/** `35` (a fixed latency) or `250-600` (a range: each game somewhere in it, drifting). */
function latencyRange(value: string): { minMs: number; maxMs: number } {
    const m: RegExpExecArray | null = /^(\d+)(?:-(\d+))?$/.exec(value.trim());
    const minMs: number = m ? Number(m[1]) : NaN;
    const maxMs: number = m && m[2] !== undefined ? Number(m[2]) : minMs;
    if (!m || minMs > maxMs || maxMs > 2_000) {
        throw new InvalidArgumentError("latency is ms (35) or a range of ms (250-600), at most 2000");
    }
    return { minMs, maxMs };
}

function planConfig(value: string): PlanConfig {
    const m: RegExpExecArray | null = /^(\d+)x(\d+)$/.exec(value.trim());
    const slots: number = m ? Number(m[1]) : NaN;
    const slotMs: number = m ? Number(m[2]) : NaN;
    if (!m || slots < 2 || slots > 16 || slotMs < 10 || slotMs > 1_000) {
        throw new InvalidArgumentError("plan is <moments>x<ms>, e.g. 8x50 (2–16 moments, 10–1000 ms apart)");
    }
    return { slots, slotMs };
}

function engineKind(value: string): EngineKind {
    if (!Object.values(EngineKind).includes(value as EngineKind)) {
        throw new InvalidArgumentError(`engine must be one of ${Object.values(EngineKind).join(", ")}`);
    }
    return value as EngineKind;
}

function library(config: GamerConfig): Library {
    return new Library(defaultBuiltInDir(), config.libraryDir);
}

/**
 * A daemon for this command: the configured one, else one of its own on a free port — two commands
 * running at once must not share one, or the first to finish stops it under the other.
 */
async function startDaemon(config: GamerConfig, headed: boolean | undefined): Promise<DaemonHandle> {
    return ensureDaemon({
        ...(config.daemon.url ? { url: config.daemon.url } : {}),
        // Training has long stretches without a browser session (a tuner call, a fine-tuning), and the daemon
        // looks for sessions only at its checks: it exits after two checks that found none, whatever ran between
        // them. At hourly checks a two-hour real-time training lost its daemon in its last tuner call. This
        // process stops the daemon it started when it ends; the checks only bound one it leaves behind.
        idleCheckSeconds: 21_600,
        port: config.daemon.url ? config.daemon.port : await freePort(),
        headless: headed === true ? false : config.daemon.headless,
        ...(config.daemon.script ? { daemonScript: config.daemon.script } : {}),
    });
}

/** Laya's live config when it plays this version (or names none): another version's lag floor is not this one's. */
function layaLiveConfigFor(game: GameDefinition, lib: Library, version: number): PlayConfig | undefined {
    const config: PlayConfig | undefined = offeredConfig(playConfigs(game, lib.profiles(game.id)), EngineKind.LAYA, true);
    return config && (config.version === undefined || config.version === version) ? config : undefined;
}

async function requireEngine(engine: DecisionEngine): Promise<void> {
    const health: EngineHealth = await engine.health();
    if (!health.ok) {
        throw new Error(`${engine.label}: ${health.detail}`);
    }
}

function printEpisode(e: EpisodeResult): void {
    console.log(
        `  episode ${e.episode}${e.seed !== undefined ? ` (seed ${e.seed})` : ""}: score ${e.score} in ${e.gameSeconds} s of game time — ${e.over ? "game over" : "budget reached"}; ` +
            `${e.decisions} decisions (median ${e.engineMedianMs ?? "?"} ms)${e.extractErrors ? `, ${e.extractErrors} extractor errors` : ""}`
    );
}

/** The emulators a command plays Android games on: booted on first use and left running for the next (`ibgamer device stop`). */
let deviceHost: DeviceHost | undefined;

/** A game session: an Android game played on an emulator, any other in the daemon's browser. */
function gameBrowser(baseUrl: string, lib: Library): GameBrowser {
    return new GameRouter(new DevtoolsClient({ baseUrl }), (): GameBrowser => {
        deviceHost ??= new DeviceHost();
        return new AndroidGame(deviceHost, (gameId: string, apk: string): string | undefined => lib.file(gameId, apk));
    });
}

const program: Command = new Command();
program.name("ibgamer").description("Plays browser games live with a fast decision engine; an LLM trains each game's profile.");

program
    .command("ui")
    .description("Open the web UI: the library, live play, training")
    .option("--port <port>", "port", int("port", 1, 65_535))
    .option("--host <host>", "address to bind (default 127.0.0.1)")
    .option("--headed", "show the browser window")
    .action(async (opts: { port?: number; host?: string; headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const handle: UiServerHandle = await startUiServer({
            ...config,
            ui: { host: opts.host ?? config.ui.host, port: opts.port ?? config.ui.port },
            daemon: { ...config.daemon, headless: opts.headed ? false : config.daemon.headless },
        });
        console.log(`IronBee Gamer UI: ${handle.url}`);
        const stop: () => void = (): void => {
            void handle.close().finally((): never => process.exit(0));
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
    });

program
    .command("play")
    .description("Play a game from the library with its active profile, or the version its config for that engine and clock names (or --profile-version)")
    .argument("<game>", "game id (see: ibgamer library list)")
    .option("--profile-version <n>", "the profile version to play", int("version", 1, 1_000_000))
    .option("--episodes <n>", "games to play", int("episodes", 1, MAX_EPISODES))
    .option("--seconds <n>", "game time per episode", int("seconds", 1, 3_600))
    .option("--seed <n>", "seed the game's randomness", int("seed", 0, 2_147_483_646))
    .option("--watch", "never faster than the game's own speed (for watching)")
    .option("--realtime", "the game's clock is not frozen: it does not wait for decisions")
    .option("--engine <kind>", `decision engine: ${Object.values(EngineKind).join(" | ")}`, engineKind)
    .option("--record <dir>", "record a video into this directory")
    .option("--headed", "show the browser window")
    .option("--verbose", "print every decision")
    .option("--no-log-decisions", "do not keep the engine's decisions as distillation data")
    .option("--plan-every <ms>", "real time, a profile that plans: a new request at least this often, several in flight (reacts sooner, asks more)", int("ms", 20, 5_000))
    .option("--lag <ms>", "real time simulated on the paused clock: each decision lands this late (ms, or a range 30-45) in game time — the same result every run", latencyRange)
    .option("--tick <ms>", "game time between two decisions, instead of the one the version is played at — for trying: the decisions are not kept", int("tick", 16, 500))
    .action(
        async (
            gameId: string,
            opts: {
                profileVersion?: number;
                episodes?: number;
                seconds?: number;
                seed?: number;
                watch?: boolean;
                realtime?: boolean;
                engine?: EngineKind;
                record?: string;
                headed?: boolean;
                verbose?: boolean;
                logDecisions: boolean;
                planEvery?: number;
                lag?: { minMs: number; maxMs: number };
                tick?: number;
            }
        ): Promise<void> => {
            const config: GamerConfig = loadConfig();
            const lib: Library = library(config);
            const game: GameDefinition = lib.game(gameId);
            const kind: EngineKind = opts.engine ?? config.engine.kind;
            // As the game's config for this engine and clock plays it — its own, else one its versions earn (the CLI
            // is not held to them): its version unless one is named, and in real time its lag floor.
            const played: PlayConfig | undefined = offeredConfig(playConfigs(game, lib.profiles(gameId)), kind, opts.realtime === true);
            const version: number | undefined = opts.profileVersion ?? played?.version;
            const minLagMs: number | undefined = opts.realtime ? played?.lagMs : undefined;
            // Laya plays with the game's fine-tuned checkpoint for the version (the active one's when none is
            // named), served here, and the profile it learned.
            const layaServers: LayaServers | undefined =
                kind === EngineKind.LAYA && !process.env.LAYA_MODEL ? new LayaServers(lib, config.layaRuntime.python, config.layaRuntime.port) : undefined;
            // What starts from here (the Laya server, the daemon, the browser) is stopped however the play ends: a
            // refusal before the first game (no profile, an engine not ready) too — a Laya server left on its port
            // would refuse the next play of another checkpoint.
            let daemon: DaemonHandle | undefined;
            let browser: GameBrowser | undefined;
            try {
                const laya: LayaSetup | undefined = layaServers ? await layaServers.engineFor(gameId, version) : undefined;
                const profile: Profile | undefined = lib.profile(gameId, version ?? laya?.profileVersion);
                if (!profile) {
                    throw new Error(`${game.name} has no profile yet: ibgamer train ${gameId}`);
                }
                if (kind === EngineKind.RULES && !profile.teacher) {
                    throw new Error(`${game.name} v${profile.version} has no rules as code: ibgamer train ${gameId} --decider rules`);
                }
                // The rules engine plays the chosen version's own rules, instant.
                const engine: DecisionEngine = laya?.engine ?? (kind === EngineKind.RULES ? new RulesTeacher(profile) : createEngine({ ...config.engine, kind }));
                await requireEngine(engine);
                daemon = await startDaemon(config, opts.headed);
                browser = gameBrowser(daemon.baseUrl, lib);
                const abort: AbortController = new AbortController();
                process.once("SIGINT", (): void => abort.abort());
                // Another tick than the one the version is played at (--tick) is tried, not the version played: its rows are
                // kept by the version's content, which the tick is no part of, so none of that play's decisions is kept.
                const playedTick: number = opts.realtime || opts.lag ? profile.tickMs : pausedTickMs(profile);
                const ownTick: boolean = opts.tick === undefined || opts.tick === playedTick;
                const log: DecisionLog | undefined = opts.logDecisions && ownTick && engine.kind === EngineKind.JEV ? new DecisionLog(lib, gameId, profile, engine.label) : undefined;
                // Plan mode (a profile with `plan`, in real time) asks for plans: none of its answers is a decision row.
                const plans: boolean = opts.realtime === true && profile.plan !== undefined;
                const ticked: string = ownTick ? "" : ` at a ${opts.tick} ms tick (played at ${playedTick} ms otherwise)`;
                console.log(`${game.name}: profile v${profile.version}${ticked}, ${engine.label}${log ? (plans ? " — plans are not kept as decisions" : ` — decisions kept in ${log.file}`) : ""}`);
                const result: PlayResult = await playGame(browser, engine, lib, {
                    game,
                    profile,
                    ...(ownTick ? {} : { tickMs: opts.tick as number }),
                    episodes: opts.episodes ?? game.budgets.episodes,
                    gameSeconds: opts.seconds ?? game.budgets.gameSeconds,
                    ...(opts.seed !== undefined ? { seeds: [opts.seed] } : {}),
                    pace: opts.realtime ? Pace.REALTIME : opts.watch ? Pace.WATCH : Pace.TURN,
                    ...(minLagMs !== undefined ? { minLagMs } : {}),
                    ...(opts.planEvery !== undefined ? { planEveryMs: opts.planEvery } : {}),
                    ...(opts.lag && !opts.realtime ? { simulatedLag: opts.lag } : {}),
                    ...(opts.record ? { recordDir: path.resolve(opts.record) } : {}),
                    signal: abort.signal,
                    hooks: {
                        onEpisodeEnd: printEpisode,
                        ...(log ? { onDecision: (d: DecisionRecord): void => log.append(d) } : {}),
                        ...(opts.verbose
                            ? {
                                onTick: (e: TickEvent): void => {
                                    console.log(`    t=${e.t} ${(e.gameMs / 1000).toFixed(2)}s ${e.asked ? e.choice : `(${e.choice})`} score ${e.score} ${JSON.stringify(e.state).slice(0, 160)}`);
                                },
                            }
                            : {}),
                    },
                });
                console.log(`mean score ${result.mean.toFixed(1)} over ${result.episodes.length} episode(s)${result.videoPath ? ` — video: ${result.videoPath}` : ""}`);
            } finally {
                await browser?.close();
                await daemon?.stop();
                await layaServers?.stop();
            }
        }
    );

/** `ibgamer train`'s options. */
interface TrainCliOptions {
    engine?: EngineKind;
    realtime?: boolean;
    iterations?: number;
    games?: number;
    note?: string;
    checkOnly?: boolean;
    /** False with --no-check: the training alone, with the trainer's own options. */
    check: boolean;
    work?: string;
    seconds?: number;
    seeds?: string;
    sequential?: boolean;
    decider?: string;
    from?: number;
    latency?: { minMs: number; maxMs: number };
    simulated?: boolean;
    plan?: PlanConfig;
    headed?: boolean;
}

/** The trainer's own options of `ibgamer train`, for a training without the check (--no-check) only. */
const TRAINER_OPTIONS: Array<keyof TrainCliOptions> = ["seconds", "seeds", "sequential", "decider", "from", "latency", "simulated", "plan"];

/** What teaching Laya needs from the CLI (src/train/train-for.ts, src/improve/): its rows, its port, its base model. */
function distillBase(config: GamerConfig, game: GameDefinition, seconds: number | undefined): Omit<DistillOptions, "gameId" | "profileVersion" | "rounds" | "studentGames" | "resume" | "lag" | "live" | "workDir" | "signal" | "hooks"> {
    return {
        teacher: TeacherKind.RULES,
        minRows: 12_000,
        gameSeconds: seconds ?? game.budgets.trainSeconds ?? game.budgets.gameSeconds,
        parallel: 2,
        epochs: 1,
        port: config.layaRuntime.port,
        base: "multilingual",
    };
}

/**
 * A training without the check (src/train/train-for.ts): `--no-check`, with the trainer's own options — or, with nothing to
 * check yet, Train's own (`forRealTime`: for real time as the UI trains for it, the rules LIVE_LATENCY late, simulated
 * on the paused clock).
 */
async function trainUnchecked(config: GamerConfig, lib: Library, game: GameDefinition, kind: EngineKind, opts: TrainCliOptions, forRealTime: boolean): Promise<void> {
    if (opts.decider !== undefined && !Object.values(Decider).includes(opts.decider as Decider)) {
        throw new Error(`--decider is ${Object.values(Decider).join(" or ")}`);
    }
    // The engine it is trained for: Jev (its rules in words, or with --decider rules the rules as code), Rules (code),
    // or Laya — the rules as code trained, then Laya taught the version kept.
    const forLaya: boolean = kind === EngineKind.LAYA;
    const decider: Decider = kind === EngineKind.JEV ? ((opts.decider ?? Decider.ENGINE) as Decider) : Decider.RULES;
    if (forLaya) {
        const python: { ok: boolean; detail: string } = await checkLayaPython(config.layaRuntime.python);
        if (!python.ok) {
            throw new Error(`${python.detail} (or point IBGAMER_LAYA_PYTHON at a Python that has it)`);
        }
    }
    // Read before the daemon starts: a bad --seeds must not leave one behind (with its 6-hour checks).
    const seeds: number[] | undefined = opts.seeds?.split(",").map((s: string): number => int("seed", 0, 2_147_483_646)(s.trim()));
    // Without its CLI a training would play every measuring game (each move Jev's, unless the rules decide), then
    // fail each tuning: refused before anything starts, as the UI refuses it.
    const trainer: { ok: boolean; detail: string } = trainerHealth(config.trainer);
    if (!trainer.ok) {
        throw new Error(`The trainer is not ready: ${trainer.detail}`);
    }
    const engine: DecisionEngine = createEngine({ ...config.engine, kind: EngineKind.JEV });
    if (decider === Decider.ENGINE) {
        await requireEngine(engine);
    }
    const workDir: string = opts.work ? path.resolve(opts.work) : mkdtempSync(path.join(tmpdir(), `ibgamer-train-${game.id}-`));
    const daemon: DaemonHandle = await startDaemon(config, opts.headed);
    const browsers: GameBrowser[] = [];
    const abort: AbortController = new AbortController();
    process.once("SIGINT", (): void => abort.abort());
    const realtime: boolean = forRealTime || opts.realtime === true;
    console.log(
        `training ${game.id}: ${decider === Decider.RULES ? "the profile's rules (teach) play" : `${engine.label} plays`}${realtime ? ", in real time" : ""}${opts.plan ? `, in plans of ${opts.plan.slots} × ${opts.plan.slotMs} ms` : ""}; trainer files in ${workDir}`
    );
    try {
        const openBrowser: () => GameBrowser = (): GameBrowser => {
            const browser: GameBrowser = gameBrowser(daemon.baseUrl, lib);
            browsers.push(browser);
            return browser;
        };
        const result: TrainForResult = await trainFor(
            {
                library: lib,
                ...gameLooks({ openBrowser, ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, dir, signal) }),
                train: (o: TrainOptions): Promise<TrainResult> => new Trainer({ library: lib, engine, openBrowser, trainer: config.trainer }).train(o),
                distill: (o: DistillOptions): Promise<DistillResult> =>
                    new Distiller({
                        library: lib,
                        ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, dir, signal),
                        openBrowser,
                        python: config.layaRuntime.python,
                    }).distill(o),
                distillDefaults: { ...distillBase(config, game, opts.seconds), rounds: 1, studentGames: 4 },
            },
            {
                gameId: game.id,
                engine: kind === EngineKind.JEV && decider === Decider.RULES ? EngineKind.RULES : kind,
                iterations: opts.iterations ?? 3,
                ...(forRealTime ? { realtime: true } : {}),
                ...(opts.note ? { note: opts.note } : {}),
                // The CLI's own: its real time as asked (the paused clock simulated, or the running one), seeds, plans, a start.
                trainOptions: {
                    decider,
                    ...(opts.seconds !== undefined ? { gameSeconds: opts.seconds } : {}),
                    ...(seeds ? { seeds } : {}),
                    parallel: !opts.sequential,
                    ...(!forRealTime && opts.realtime ? { realtime: true } : {}),
                    ...(opts.latency !== undefined ? { latency: opts.latency } : {}),
                    ...(opts.plan ? { plan: opts.plan } : {}),
                    ...(opts.simulated ? { simulated: true } : {}),
                    ...(opts.from !== undefined ? { fromVersion: opts.from } : {}),
                },
                workDir,
                signal: abort.signal,
                hooks: {
                    train: { onLog: (line: string): void => console.log(line) },
                    distill: { onLog: (line: string): void => console.log(line), onPhase: (detail: string): void => console.log(`— ${detail}`) },
                    onTeach: (version: number, alone: boolean): void => console.log(alone ? `Laya has no model of v${version} yet: it learns that version` : `Laya learns v${version}, the version kept`),
                },
            }
        );
        const trained: TrainResult | undefined = result.trained;
        if (trained) {
            console.log(
                trained.savedVersions.length
                    ? `saved ${trained.savedVersions.map((v: number): string => `v${v}`).join(", ")}; best: v${trained.bestVersion} (mean ${trained.bestMean?.toFixed(1)}); active: v${lib.activeVersion(game.id)}`
                    : `no new version beat v${trained.bestVersion}`
            );
        }
        if (result.taught) {
            console.log(`Laya learnt v${result.taught.version}: ${result.taught.result.checkpoint}`);
        } else if (result.untaught) {
            console.log(`Laya: ${result.untaught}`);
        }
    } finally {
        await Promise.all(browsers.map((b: GameBrowser): Promise<void> => b.close()));
        await daemon.stop();
    }
}

/**
 * Train with something to check (src/improve/): checked; what loses fixed, else the version trained for a higher
 * score; checked again, the change kept only if it plays better — or, --check-only, the check alone.
 */
async function trainChecked(config: GamerConfig, lib: Library, game: GameDefinition, kind: EngineKind, live: boolean, opts: TrainCliOptions): Promise<void> {
    // A fix may train (the trainer's CLI) or teach Laya (its Python): refused before anything starts, as the UI refuses it.
    if (!opts.checkOnly) {
        const trainer: { ok: boolean; detail: string } = trainerHealth(config.trainer);
        if (!trainer.ok) {
            throw new Error(`The trainer is not ready: ${trainer.detail}`);
        }
    }
    if (kind === EngineKind.LAYA) {
        const python: { ok: boolean; detail: string } = await checkLayaPython(config.layaRuntime.python);
        if (!python.ok) {
            throw new Error(`${python.detail} (or point IBGAMER_LAYA_PYTHON at a Python that has it)`);
        }
    }
    const jev: DecisionEngine = createEngine({ ...config.engine, kind: EngineKind.JEV });
    if (kind === EngineKind.JEV) {
        await requireEngine(jev);
    }
    const layaServers: LayaServers | undefined = kind === EngineKind.LAYA ? new LayaServers(lib, config.layaRuntime.python, config.layaRuntime.port) : undefined;
    const daemon: DaemonHandle = await startDaemon(config, opts.headed);
    const browsers: GameBrowser[] = [];
    const openBrowser: () => GameBrowser = (): GameBrowser => {
        const browser: GameBrowser = gameBrowser(daemon.baseUrl, lib);
        browsers.push(browser);
        return browser;
    };
    const engines: ImproveEngines = {
        engineFor: async (k: EngineKind, version: number | undefined): Promise<{ engine: DecisionEngine; profileVersion: number }> => {
            if (k === EngineKind.LAYA && layaServers) {
                const setup: LayaSetup = await layaServers.engineFor(game.id, version);
                return { engine: setup.engine, profileVersion: setup.profileVersion };
            }
            const profile: Profile | undefined = lib.profile(game.id, version);
            if (!profile) {
                throw new Error(`${game.name} has no profile yet: ibgamer train ${game.id}`);
            }
            if (k === EngineKind.RULES && !profile.teacher) {
                throw new Error(`${game.name} v${profile.version} has no rules as code`);
            }
            return { engine: k === EngineKind.RULES ? new RulesTeacher(profile) : jev, profileVersion: profile.version };
        },
        release: async (): Promise<void> => {
            await layaServers?.stop();
        },
    };
    const abort: AbortController = new AbortController();
    process.once("SIGINT", (): void => abort.abort());
    const printGame: (side: string, g: CheckGame) => void = (side: string, g: CheckGame): void => {
        console.log(
            `  ${side}, seed ${g.seed}: ${g.score} in ${g.seconds} s${g.lagMs !== undefined ? `, inputs at ${g.lagMs} ms` : ""}${g.engineMs !== undefined ? ` (${g.engineMs} ms a decision)` : ""}, ${g.decisions} decisions` +
                `${g.disagreements ? ` (${g.disagreements} otherwise than the rules)` : ""}`
        );
    };
    const printWhere: (report: CheckReport) => void = (report: CheckReport): void => {
        for (const g of report.played.games) {
            if (g.divergences?.length) {
                console.log(`  seed ${g.seed} (${g.score}): ${g.divergences.map((d: Divergence): string => `${d.atS} s${d.score !== undefined ? ` at ${d.score}` : ""} ${d.chose} (the rules: ${d.rules})`).join("; ")}`);
            }
        }
    };
    try {
        if (opts.checkOnly) {
            const played: PlayConfig | undefined = offeredConfig(playConfigs(game, lib.profiles(game.id)), kind, live);
            const { engine, profileVersion }: { engine: DecisionEngine; profileVersion: number } = await engines.engineFor(kind, played?.version);
            const profile: Profile = lib.profile(game.id, profileVersion) as Profile;
            console.log(`${game.name} v${profile.version}, ${engine.label}, the clock ${live ? "running" : "paused"}:`);
            const minLagMs: number | undefined = live ? liveFloorMs(profile, played?.version === profileVersion ? played : undefined) : undefined;
            const report: CheckReport = await checkPlay(openBrowser, lib, {
                game,
                profile,
                engine,
                live,
                ...(minLagMs !== undefined ? { minLagMs } : {}),
                // The rules at the slow end too, as Train's check plays them.
                ...(live ? { slowMs: LIVE_LATENCY.maxMs } : {}),
                ...(opts.games !== undefined ? { gamesPerSeed: opts.games } : {}),
                signal: abort.signal,
                onGame: printGame,
            });
            console.log(`${report.verdict === Verdict.NOTHING ? "nothing plays worse" : `to fix: ${report.verdict === Verdict.RULES ? "the rules" : engine.label}`} — ${report.why}`);
            if (report.sameGames) {
                console.log("  its seeds played the very same game (the same score in as many decisions): the seeds do not change this game, and the check saw one");
            }
            printWhere(report);
            return;
        }
        const say: (line: string) => void = (line: string): void => console.log(line);
        // Beside the library, as the UI's runs are: Laya's checkpoint is kept aside there (a clone: the same volume), and
        // moved back on an undo.
        let workDir: string;
        if (opts.work) {
            workDir = path.resolve(opts.work);
        } else {
            mkdirSync(config.runsDir, { recursive: true });
            workDir = mkdtempSync(path.join(config.runsDir, `train-${game.id}-`));
        }
        const result: ImproveResult = await new Improver({
            library: lib,
            openBrowser,
            engines,
            train: (o: TrainOptions): Promise<TrainResult> => new Trainer({ library: lib, engine: jev, openBrowser, trainer: config.trainer }).train(o),
            distill: (o: DistillOptions): Promise<DistillResult> =>
                new Distiller({
                    library: lib,
                    ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, dir, signal),
                    openBrowser,
                    python: config.layaRuntime.python,
                }).distill(o),
            ...gameLooks({ openBrowser, ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, dir, signal) }),
            distillDefaults: distillBase(config, game, undefined),
        }).improve({
            gameId: game.id,
            engine: kind,
            live,
            ...(opts.note ? { note: opts.note } : {}),
            ...(opts.iterations !== undefined ? { iterations: opts.iterations } : {}),
            ...(opts.games !== undefined ? { gamesPerSeed: opts.games } : {}),
            workDir,
            signal: abort.signal,
            hooks: {
                onLog: say,
                onGame: printGame,
                onCheck: (_when: "before" | "after", report: CheckReport): void => printWhere(report),
                train: { onLog: say },
                distill: { onLog: say, onPhase: (detail: string): void => say(`— ${detail}`) },
            },
        });
        console.log(`${result.outcome}${result.done.length ? `:\n  ${result.done.join("\n  ")}` : ""}`);
    } finally {
        await Promise.all(browsers.map((b: GameBrowser): Promise<void> => b.close()));
        await daemon.stop();
        await layaServers?.stop();
    }
}

program
    .command("train")
    .description(
        "Make a game play better with an engine on a clock, as the UI's Train: it plays the game beside its rules, finds what loses — the engine or the rules — and fixes that (Laya taught more, Jev's instructions or the rules trained), else trains for a higher score; plays it again and keeps the change only if it plays better. With nothing to check yet (no version, Laya with no model of the version, a clock the game is not played on yet) it trains from there"
    )
    .argument("<game>", "game id")
    .option("--engine <kind>", `the engine: ${Object.values(EngineKind).join(" | ")} (default: IBGAMER_ENGINE's)`, engineKind)
    .option("--realtime", "with the clock running (default: paused); with --no-check, every training game played with the clock never paused")
    .option("--iterations <n>", "the training's iterations (default 3; with something to check, 4 with the clock running, 2 for Jev)", int("iterations", 1, 50))
    .option("--games <n>", `games a seed in a check (default: ${LIVE_GAMES_PER_SEED} with the clock running, ${PAUSED_GAMES_PER_SEED} paused)`, int("games", 1, 20))
    .option("--note <text>", `notes for the trainer — what you saw the game played do, or want it to do — told to it in every prompt: the version is trained with them whatever the check finds (at most ${MAX_USER_NOTE_CHARS} characters; a version is still kept only on its scores)`, noteText)
    .option("--check-only", "only the check: what loses, and where")
    .option("--no-check", "only the training, no check before or after it: the trainer's own options below apply")
    .option("--work <dir>", "where the training's files go (default: a temporary directory; with something to check, beside the runs)")
    .option("--seconds <n>", "with --no-check: game time per training game", int("seconds", 1, 3_600))
    .option("--seeds <list>", "with --no-check: comma-separated seeds every version is compared on")
    .option("--sequential", "with --no-check: play an evaluation's games one after another (default: at once)")
    .option("--decider <kind>", "with --no-check, for Jev: what decides while training: engine (Jev reads the instructions; default) | rules (the profile's teach(state), instant)")
    .option("--from <version>", "with --no-check: the version to start from (default: the active one; the versions kept are then not made active)", int("version", 1, 1_000_000))
    .option(
        "--latency <ms>",
        `with --no-check --realtime --decider rules: how late the rules answer, as the engine that will play does — ms (35) or a range (250-600: each game somewhere in it, drifting) (default 30; --simulated: ${LIVE_LATENCY.minMs}-${LIVE_LATENCY.maxMs}, as Laya plays live)`,
        latencyRange
    )
    .option(
        "--simulated",
        "with --no-check --realtime: simulate it on the paused clock — each decision lands --latency after its frame in game time — so every run gives the same result; over a range, each seed is played at its low end, middle and high end"
    )
    .option("--plan <n>x<ms>", "with --no-check --realtime, for a slow engine: one request decides the next n moments, ms apart (e.g. 8x50)", planConfig)
    .option("--headed", "show the browser windows")
    .action(async (gameId: string, opts: TrainCliOptions): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const game: GameDefinition = lib.game(gameId);
        const kind: EngineKind = opts.engine ?? config.engine.kind;
        if (!opts.check) {
            if (opts.checkOnly || opts.games !== undefined) {
                throw new Error(`--${opts.checkOnly ? "check-only" : "games"} is the check's: not with --no-check`);
            }
            await trainUnchecked(config, lib, game, kind, opts, false);
            return;
        }
        const own: string[] = TRAINER_OPTIONS.filter((k: keyof TrainCliOptions): boolean => opts[k] !== undefined).map((k: keyof TrainCliOptions): string => `--${k}`);
        if (own.length) {
            throw new Error(`${own.join(", ")}: the trainer's own, for a training without the check (--no-check)`);
        }
        const live: boolean = opts.realtime === true;
        if (live && kind === EngineKind.JEV) {
            throw new Error("Jev is not played with the clock running: a decision takes it ~275 ms");
        }
        const nothingYet: string | undefined = nothingToCheck(lib, game, kind, live);
        if (nothingYet !== undefined) {
            if (opts.checkOnly) {
                throw new Error(`Nothing to check yet: ${nothingYet}`);
            }
            console.log(`nothing to check yet (${nothingYet}): a training`);
            await trainUnchecked(config, lib, game, kind, opts, live);
            return;
        }
        await trainChecked(config, lib, game, kind, live, opts);
    });

program
    .command("probe")
    .description("Which rendering tech and engine a game page uses, and the perception adapter that fits")
    .argument("<url>", "the game page")
    .option("--headed", "show the browser window")
    .action(async (url: string, opts: { headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const daemon: DaemonHandle = await startDaemon(config, opts.headed);
        const browser: DevtoolsClient = new DevtoolsClient({ baseUrl: daemon.baseUrl });
        try {
            await browser.open({ url, adapters: [Adapter.PROBE], freezeClock: false, bootMs: 4_000 });
            const probe: ProbeResult = await browser.probe();
            console.log(JSON.stringify(probe, null, 2));
        } finally {
            await browser.close();
            await daemon.stop();
        }
    });

program
    .command("measure")
    .description("Measure a version again, as training records it: its rules on the training seeds, on the unseen ones, random play, real time simulated at its lag — and save it")
    .argument("<game>", "game id")
    .option("--profile-version <n>", "the version (default: the active one)", int("version", 1, 1_000_000))
    .option("--headed", "show the browser windows")
    .action(async (gameId: string, opts: { profileVersion?: number; headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const game: GameDefinition = lib.game(gameId);
        const profile: Profile | undefined = lib.profile(gameId, opts.profileVersion);
        if (!profile) {
            throw new Error(`${game.name} has no profile yet: ibgamer train ${gameId}`);
        }
        const daemon: DaemonHandle = await startDaemon(config, opts.headed);
        try {
            const customScript: string | undefined = customScriptOf(lib, { game });
            const before: ProfileResults | undefined = profile.results;
            const results: ProfileResults = await measureVersion((): GameBrowser => gameBrowser(daemon.baseUrl, lib), game, profile, customScript ? { customScript } : {});
            lib.saveResults(gameId, profile.version, results);
            const part: (label: string, m: { mean: number; scores: number[] } | undefined) => string = (label: string, m: { mean: number; scores: number[] } | undefined): string =>
                m ? `, ${label} ${m.mean} [${m.scores.join(", ")}]` : "";
            const line: (r: ProfileResults | undefined) => string = (r: ProfileResults | undefined): string =>
                r
                    ? `${r.mean} [${r.scores.join(", ")}]${part("real time", r.realtime)}${r.realtime ? ` at ${r.realtime.lagMs ?? "?"} ms` : ""}` +
                      `${part("real time on unseen seeds", r.realtime?.test)}${part("unseen seeds", r.test)}${part("random", r.random)}`
                    : "not measured";
            console.log(`${game.name} v${profile.version}\n  before: ${line(before)}\n  now:    ${line(results)}`);
        } finally {
            await daemon.stop();
        }
    });

program
    .command("check")
    .description("Does a game replay? The same seed played twice, the profile's rules deciding: the first frame that differs, and where")
    .argument("<game>", "game id")
    .option("--seed <n>", "the seed", int("seed", 0, 2_147_483_646), 101)
    .option("--seconds <n>", "game time of each play", int("seconds", 1, 600), 20)
    .option("--profile-version <n>", "the profile whose rules decide (default: the active one)", int("version", 1, 1_000_000))
    .option("--parallel", "both plays at the same time, as training's evaluations play (default: one after the other)")
    .option("--headed", "show the browser windows")
    .action(async (gameId: string, opts: { seed: number; seconds: number; profileVersion?: number; parallel?: boolean; headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const game: GameDefinition = lib.game(gameId);
        const profile: Profile | undefined = lib.profile(gameId, opts.profileVersion);
        const daemon: DaemonHandle = await startDaemon(config, opts.headed);
        try {
            const customScript: string | undefined = customScriptOf(lib, { game });
            const result: CheckResult = await checkReplay((): GameBrowser => gameBrowser(daemon.baseUrl, lib), game, profile, {
                seed: opts.seed,
                gameSeconds: opts.seconds,
                ...(opts.parallel ? { parallel: true } : {}),
                ...(customScript ? { customScript } : {}),
            });
            const how: string = `${game.name}${profile ? ` v${profile.version}${profile.teacher ? ", its rules deciding" : ", the idle action"}` : ", no input"}, seed ${opts.seed}, ${opts.parallel ? "both at once" : "one after the other"}`;
            if (result.diverged) {
                const d: NonNullable<CheckResult["diverged"]> = result.diverged;
                console.log(`${how}: DIFFERENT from frame ${d.frame} (${(d.gameMs / 1000).toFixed(2)} s): ${d.where}${d.choices?.[0] !== undefined ? ` — after ${d.choices[0]} / ${d.choices[1]}` : ""}`);
                process.exitCode = 1;
            } else {
                console.log(`${how}: the same for all ${result.frames} frames`);
            }
            console.log(`  ends: ${result.ends[0]} | ${result.ends[1]}`);
        } finally {
            await daemon.stop();
        }
    });

program
    .command("test")
    .description("Test a game as an expert tester: the trainer works out its edge cases from its rules, its code and its pictures, each is tried in the game, and what happened and what was drawn are judged — with a report and pictures")
    .argument("<game>", "game id")
    .option("--cases <n>", `edge cases to try (default: as many as the trainer finds the game has, ${MAX_CASES} at most)`, int("cases", 1, MAX_CASES))
    .option("--seconds <n>", "the longest a case may take, game time (default: the game's own, 120 at most)", int("seconds", 1, MAX_CASE_SECONDS))
    .option("--seed <n>", "the seed the cases are tried on, where a case names none", int("seed", 0, 2_147_483_646))
    .option("--profile-version <n>", "the version whose rules bring the game to where a case begins", int("version", 1, 1_000_000))
    .option("--note <text>", "optional: what to look at first, in your words", noteText)
    .option("--low-faults", "report small faults too (default: as set in the UI, off until it is turned on there)")
    .option("--headed", "show the browser window")
    .action(async (gameId: string, opts: { lowFaults?: boolean; cases?: number; seconds?: number; seed?: number; profileVersion?: number; note?: string; headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const game: GameDefinition = lib.game(gameId);
        const profile: Profile | undefined = lib.profile(gameId, opts.profileVersion);
        if (opts.profileVersion !== undefined && !profile) {
            throw new Error(`${game.name} has no profile v${opts.profileVersion}`);
        }
        const trainer: { ok: boolean; detail: string } = trainerHealth(config.trainer);
        if (!trainer.ok) {
            throw new Error(`the trainer works out the edge cases and judges them: ${trainer.detail}`);
        }
        // Kept as the UI keeps its runs: it lists this one too, with its pictures.
        const store: RunStore = new RunStore(config.runsDir);
        const record: RunRecord = {
            id: `${Date.now()}-${randomUUID().slice(0, 8)}`,
            kind: RunKind.TEST,
            gameId: game.id,
            gameName: game.name,
            ...(profile ? { version: profile.version } : {}),
            engine: profile?.teacher ? "the tester, the rules playing between" : "the tester",
            status: RunStatus.RUNNING,
            phase: "starting",
            startedAt: Date.now(),
            settings: { episodes: opts.cases ?? 0, gameSeconds: opts.seconds ?? Math.min(120, game.budgets.gameSeconds), ...(opts.note ? { note: opts.note } : {}) },
            episodes: [],
            log: [],
        };
        const workDir: string = store.runDir(record.id);
        const abort: AbortController = new AbortController();
        const stop: () => void = (): void => abort.abort();
        process.once("SIGINT", stop);
        const daemon: DaemonHandle = await startDaemon(config, opts.headed);
        try {
            const customScript: string | undefined = customScriptOf(lib, { game });
            const report: EdgeReport = await new EdgeTester({
                openBrowser: (): GameBrowser => gameBrowser(daemon.baseUrl, lib),
                ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, dir, signal),
            }).test({
                game,
                ...(profile ? { profile } : {}),
                ...(customScript ? { customScript } : {}),
                workDir,
                ...(opts.cases !== undefined ? { cases: opts.cases } : {}),
                maxSeconds: record.settings.gameSeconds,
                low: opts.lowFaults ?? readTestSettings(config.home).lowFaults,
                ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
                ...(opts.note ? { note: opts.note } : {}),
                signal: abort.signal,
                onPhase: (text: string): void => console.log(`— ${text}`),
                onLog: (line: string): void => {
                    record.log?.push(line);
                    console.log(line);
                },
                onReport: (edge: EdgeReport): void => {
                    record.edge = edge;
                    store.save(record);
                },
            });
            record.status = report.stopped ? RunStatus.STOPPED : RunStatus.DONE;
            record.phase = report.stopped ? "stopped" : "done";
            const counts: string = Object.values(EdgeVerdict)
                .map((v: EdgeVerdict): [EdgeVerdict, number] => [v, report.results.filter((r: EdgeResult): boolean => r.verdict === v).length])
                .filter(([, n]: [EdgeVerdict, number]): boolean => n > 0)
                .map(([v, n]: [EdgeVerdict, number]): string => `${n} ${VERDICT_WORDS[v]}`)
                .join(", ");
            console.log(`${game.name}: ${counts || "nothing tried"}${report.stopped ? " (stopped)" : ""}. Report: ${path.join(workDir, REPORT_FILE)}`);
        } catch (err: unknown) {
            record.status = RunStatus.FAILED;
            record.phase = "failed";
            record.error = err instanceof Error ? err.message : String(err);
            throw err;
        } finally {
            process.removeListener("SIGINT", stop);
            record.endedAt = Date.now();
            store.save(record);
            await daemon.stop();
        }
    });

program
    .command("film-faults")
    .description("Make the videos of the faults a kept test found (each case with one is played again as it was and filmed) and mark where in the picture and the video each fault is; nothing is judged again")
    .argument("<run>", "the test's run id (its folder's name)")
    .option("--low-faults", "small faults too (default: as set in the UI, off until it is turned on there)")
    .option("--again", "film those that have a video too")
    .option("--headed", "show the browser window")
    .action(async (runId: string, opts: { lowFaults?: boolean; again?: boolean; headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const store: RunStore = new RunStore(config.runsDir);
        const record: RunRecord | undefined = store.list(Number.MAX_SAFE_INTEGER).find((r: RunRecord): boolean => r.id === runId);
        if (!record?.edge) {
            throw new Error(`${runId} is not a test that was kept`);
        }
        const game: GameDefinition = lib.game(record.gameId);
        const profile: Profile | undefined = lib.profile(record.gameId, record.version);
        const customScript: string | undefined = customScriptOf(lib, { game });
        const abort: AbortController = new AbortController();
        const stop: () => void = (): void => abort.abort();
        process.once("SIGINT", stop);
        const daemon: DaemonHandle = await startDaemon(config, opts.headed);
        try {
            const tester: EdgeTester = new EdgeTester({
                openBrowser: (): GameBrowser => gameBrowser(daemon.baseUrl, lib),
                ask: (prompt: string, workDir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, workDir, signal),
            });
            const options: EdgeTestOptions = {
                game,
                ...(profile ? { profile } : {}),
                ...(customScript ? { customScript } : {}),
                workDir: store.runDir(record.id),
                low: opts.lowFaults ?? readTestSettings(config.home).lowFaults,
                signal: abort.signal,
                onPhase: (text: string): void => console.log(`— ${text}`),
                onLog: (line: string): void => console.log(line),
            };
            const filmed: number = await tester.filmReport(options, record.edge, (): void => store.save(record), opts.again);
            const trainer: { ok: boolean; detail: string } = trainerHealth(config.trainer);
            const marked: number = trainer.ok ? await tester.spotAll(options, record.edge, (): void => store.save(record)) : 0;
            if (!trainer.ok) {
                console.log(`the faults are not marked: ${trainer.detail}`);
            }
            console.log(`${game.name}: ${filmed} video(s), ${marked} fault(s) marked. Report: ${path.join(store.runDir(record.id), REPORT_FILE)}`);
        } finally {
            process.removeListener("SIGINT", stop);
            await daemon.stop();
        }
    });

program
    .command("start")
    .description("Find the way into a game's play: the trainer reads each screen (a title, menus, a name to type, loading) and names the next input, the steps are checked on a fresh load, and the game's start is saved")
    .argument("<game>", "game id")
    .option("--work <dir>", "where the screenshots and the trainer's prompts go (default: a temporary folder)")
    .option("--headed", "show the browser window")
    .action(async (gameId: string, opts: { work?: string; headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const game: GameDefinition = lib.game(gameId);
        const trainer: { ok: boolean; detail: string } = trainerHealth(config.trainer);
        if (!trainer.ok) {
            throw new Error(`the trainer reads the screens: ${trainer.detail}`);
        }
        const workDir: string = path.resolve(opts.work ?? mkdtempSync(path.join(tmpdir(), `ibgamer-start-${gameId}-`)));
        const daemon: DaemonHandle = await startDaemon(config, opts.headed);
        try {
            const customScript: string | undefined = customScriptOf(lib, { game });
            const found: FoundStart = await new StartFinder({
                openBrowser: (): GameBrowser => gameBrowser(daemon.baseUrl, lib),
                ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, dir, signal),
            }).find({
                game,
                workDir,
                ...(customScript ? { customScript } : {}),
                onLog: (line: string): void => console.log(line),
                onPhase: (text: string): void => console.log(`— ${text}`),
            });
            lib.saveGame({ ...game, start: found.start, startFound: true });
            console.log(
                `${game.name}: ${found.added ? `${found.added} step(s) added to the start` : "the start already reaches play"} — ${found.screen}; checked on seed ${found.verifiedOn.join(", ")}. Saved. (screens: ${workDir})`
            );
        } finally {
            await daemon.stop();
        }
    });

const layaCommand: Command = program.command("laya").description("Local Laya: distil a game's decisions into a checkpoint that plays it in tens of milliseconds");

layaCommand
    .command("distill")
    .description("The trainer's rules teach Laya: the teacher plays (labelled states) → fine-tune → DAgger rounds → Laya plays the profile's seeds")
    .argument("<game>", "game id")
    .option("--teacher <kind>", "rules: the profile's teach(state), written by the trainer when missing | engine: Jev reads the instructions", "rules")
    .option("--profile-version <n>", "the version Laya learns (default: the active one)", int("version", 1, 1_000_000))
    .option("--min-rows <n>", "teacher decisions wanted before training", int("rows", 100, 1_000_000), 12_000)
    .option("--seconds <n>", "game time of a teacher / student game", int("seconds", 5, 3_600))
    .option("--parallel <n>", "games at once", int("parallel", 1, 8), 2)
    .option("--rounds <n>", "DAgger rounds", int("rounds", 0, 10), 1)
    .option("--resume", "go on from the profile's latest checkpoint: --rounds more DAgger rounds, kept only if it plays better")
    .option("--student-games <n>", "Laya games per DAgger round", int("games", 1, 32), 4)
    .option("--epochs <n>", "fine-tuning epochs of the first training", amount("epochs"), 1)
    .option("--round-epochs <n>", "epochs of a DAgger round (it continues from the round before)", amount("round epochs"))
    .option("--base <checkpoint>", "Laya checkpoint to start from (english | multilingual | a directory)", "multilingual")
    .option("--device <device>", "mps | cuda | cpu (default: the best there is)")
    .option("--pause <seconds>", "rest after each fine-tuning step: 0 is fastest, more keeps the machine usable", amount("pause", true), 0.25)
    .option(
        "--lag <ms>",
        `for a lag-aware version: half the teacher's labelled states and half the student's games come from games simulating real time on the paused clock, each decision landing this late (ms, or a range 45-60) in game time; the profile's seeds are played paused, then once more with the lag (default for a lag-aware version: ${LIVE_LATENCY.minMs}-${LIVE_LATENCY.maxMs}, and with --resume the lag its checkpoint was distilled with; 0: none)`,
        latencyRange
    )
    .option("--live", `the DAgger rounds' Laya games played live, the clock running, one at a time: Laya corrected on the states it meets in real time (each game's inputs held to its own floor, from the version's live lag to ${LIVE_LATENCY.maxMs} ms)`)
    .option("--work <dir>", "where the student's visited states go (default: a temporary directory)")
    .action(
        async (
            gameId: string,
            opts: {
                teacher: string;
                profileVersion?: number;
                minRows: number;
                seconds?: number;
                parallel: number;
                rounds: number;
                resume?: boolean;
                studentGames: number;
                epochs: number;
                roundEpochs?: number;
                base: string;
                device?: string;
                pause: number;
                lag?: { minMs: number; maxMs: number };
                live?: boolean;
                work?: string;
            }
        ): Promise<void> => {
            const config: GamerConfig = loadConfig();
            const lib: Library = library(config);
            const game: GameDefinition = lib.game(gameId);
            const python: { ok: boolean; detail: string } = await checkLayaPython(config.layaRuntime.python);
            if (!python.ok) {
                throw new Error(`${python.detail} (or point IBGAMER_LAYA_PYTHON at a Python that has it)`);
            }
            if (!Object.values(TeacherKind).includes(opts.teacher as TeacherKind)) {
                throw new Error(`--teacher is ${Object.values(TeacherKind).join(" or ")}`);
            }
            const teacherKind: TeacherKind = opts.teacher as TeacherKind;
            // A version without its rules as code has the trainer write them first (a resume of one is refused instead):
            // without its CLI the run would stop there, after the daemon started — refused before it, as the UI refuses it.
            const learnt: Profile | undefined = lib.profile(gameId, opts.profileVersion);
            if (teacherKind === TeacherKind.RULES && !opts.resume && learnt && !learnt.teacher) {
                const trainer: { ok: boolean; detail: string } = trainerHealth(config.trainer);
                if (!trainer.ok) {
                    throw new Error(`The trainer is not ready: ${trainer.detail} (${game.name} v${learnt.version} has no rules as code, and the trainer writes them first)`);
                }
            }
            const engine: DecisionEngine | undefined = teacherKind === TeacherKind.ENGINE ? createEngine({ ...config.engine, kind: EngineKind.JEV }) : undefined;
            if (engine) {
                await requireEngine(engine);
            }
            const daemon: DaemonHandle = await startDaemon(config, false);
            const browsers: GameBrowser[] = [];
            const abort: AbortController = new AbortController();
            process.once("SIGINT", (): void => abort.abort());
            try {
                const result: DistillResult = await new Distiller({
                    library: lib,
                    ...(engine ? { engine } : {}),
                    ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> =>
                        askTrainer(config.trainer, prompt, dir, signal),
                    openBrowser: (): GameBrowser => {
                        const browser: GameBrowser = gameBrowser(daemon.baseUrl, lib);
                        browsers.push(browser);
                        return browser;
                    },
                    python: config.layaRuntime.python,
                }).distill({
                    gameId,
                    ...(opts.profileVersion !== undefined ? { profileVersion: opts.profileVersion } : {}),
                    teacher: teacherKind,
                    minRows: opts.minRows,
                    gameSeconds: opts.seconds ?? game.budgets.trainSeconds ?? game.budgets.gameSeconds,
                    parallel: opts.parallel,
                    rounds: opts.rounds,
                    ...(opts.resume ? { resume: true } : {}),
                    studentGames: opts.studentGames,
                    epochs: opts.epochs,
                    ...(opts.roundEpochs !== undefined ? { roundEpochs: opts.roundEpochs } : {}),
                    port: config.layaRuntime.port,
                    base: opts.base,
                    ...(opts.device ? { device: opts.device } : {}),
                    pause: opts.pause,
                    // A version trained for real time learns its live states too, unless --lag says otherwise (0: none); a
                    // resume goes on with the lag its checkpoint was distilled with (the distiller reads its record).
                    ...(opts.lag ? { lag: opts.lag } : !opts.resume && learnt?.lagAware ? { lag: LIVE_LATENCY } : {}),
                    // Live, the inputs held as Laya's live play holds them: its config's lag (a config for this version), else the version's floor.
                    ...(opts.live && learnt ? { live: { minLagMs: liveFloorMs(learnt, layaLiveConfigFor(game, lib, learnt.version)) ?? 0, maxLagMs: LIVE_LATENCY.maxMs } } : {}),
                    workDir: opts.work ? path.resolve(opts.work) : mkdtempSync(path.join(tmpdir(), `ibgamer-distill-${gameId}-`)),
                    signal: abort.signal,
                    hooks: { onLog: (line: string): void => console.log(line), onPhase: (p: string): void => console.log(`— ${p}`) },
                });
                // A resumed checkpoint whose record names no teacher gives none: the clause is left out, not left empty.
                console.log(`checkpoint ${result.checkpoint} (profile v${result.profileVersion}${result.teacher ? `, taught by ${result.teacher}` : ""})`);
            } finally {
                await Promise.all(browsers.map((b: GameBrowser): Promise<void> => b.close()));
                await daemon.stop();
            }
        }
    );

layaCommand
    .command("setup")
    .description("Make a Python environment with Laya for ibgamer (<home>/laya-venv): pip install laya[serve]")
    .option("--python <python>", "the Python to make it with (3.10+)", "python3")
    .action(async (opts: { python: string }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const venv: string = path.join(config.home, "laya-venv");
        const run: (command: string, args: string[]) => Promise<void> = (command: string, args: string[]): Promise<void> =>
            new Promise<void>((resolve: () => void, reject: (err: Error) => void): void => {
                const child: ChildProcess = spawn(command, args, { stdio: "inherit" });
                child.on("error", reject);
                child.on("exit", (code: number | null): void => (code === 0 ? resolve() : reject(new Error(`${command} ${args[0]} … exited with ${code}`))));
            });
        console.log(`making ${venv} with ${opts.python}`);
        await run(opts.python, ["-m", "venv", venv]);
        await run(layaVenvPython(config.home), ["-m", "pip", "install", "--upgrade", "pip"]);
        await run(layaVenvPython(config.home), ["-m", "pip", "install", "-r", path.join(layaScriptsDir(), "requirements.txt")]);
        const check: { ok: boolean; detail: string } = await checkLayaPython(layaVenvPython(config.home));
        console.log(check.ok ? `ready: ${check.detail}` : check.detail);
    });

layaCommand
    .command("eval")
    .description(
        "The checkpoint a Laya play takes plays the profile's seeds (a single game at a time): of the version's checkpoints (the active one's, or --profile-version's), the one whose student played best when it was distilled — the newest when none was measured"
    )
    .argument("<game>", "game id")
    .option("--profile-version <n>", "the version whose checkpoint plays (default: the active one's, else the newest checkpoint's version)", int("version", 1, 1_000_000))
    .option("--seconds <n>", "game time per game (default: the profile's)", int("seconds", 5, 3_600))
    .action(async (gameId: string, opts: { profileVersion?: number; seconds?: number }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const game: GameDefinition = lib.game(gameId);
        const checkpoint: LayaCheckpoint | undefined = checkpointFor(currentCheckpoints(lib, gameId), opts.profileVersion, lib.activeVersion(gameId));
        if (!checkpoint) {
            throw new Error(`${gameId}${opts.profileVersion !== undefined ? ` v${opts.profileVersion}` : ""} has no checkpoint: ibgamer laya distill ${gameId}${opts.profileVersion !== undefined ? ` --profile-version ${opts.profileVersion}` : ""}`);
        }
        const profile: Profile | undefined = lib.profile(gameId, checkpointProfileVersion(checkpoint));
        if (!profile) {
            throw new Error(`${checkpoint.name}: its profile version is not in the library`);
        }
        // What the distillation recorded: the teacher it had (the reference is labelled by it), its rows.
        const file: string = path.join(checkpoint.dir, "distill.json");
        let recorded: Record<string, unknown> | undefined;
        try {
            recorded = JSON.parse(readFileSync(file, "utf-8")) as Record<string, unknown>;
        } catch {
            recorded = undefined;
        }
        // No record (a stopped distillation leaves none) or an empty teacher: unknown, not an engine.
        const teacher: string | undefined = typeof recorded?.teacher === "string" && recorded.teacher !== "" ? recorded.teacher : undefined;
        const taughtBy: TeacherKind = teacher !== undefined && !teacher.startsWith("rules") ? TeacherKind.ENGINE : TeacherKind.RULES;
        const abort: AbortController = new AbortController();
        process.once("SIGINT", (): void => abort.abort());
        const daemon: DaemonHandle = await startDaemon(config, false);
        const browsers: GameBrowser[] = [];
        try {
            const result: DistillResult = await new Distiller({
                library: lib,
                python: config.layaRuntime.python,
                ask: (): Promise<string> => Promise.reject(new Error("evaluation asks no trainer")),
                openBrowser: (): GameBrowser => {
                    const browser: GameBrowser = gameBrowser(daemon.baseUrl, lib);
                    browsers.push(browser);
                    return browser;
                },
            }).evaluate(game, opts.seconds ? { ...profile, results: profile.results ? { ...profile.results, gameSeconds: opts.seconds } : undefined } : profile, checkpoint.dir, {
                gameId,
                teacher: taughtBy,
                minRows: 0,
                gameSeconds: opts.seconds ?? game.budgets.gameSeconds,
                parallel: 1,
                rounds: 0,
                studentGames: 0,
                epochs: 0,
                port: config.layaRuntime.port,
                workDir: tmpdir(),
                signal: abort.signal,
                hooks: { onLog: (line: string): void => console.log(line) },
            });
            // The student's scores are refreshed; what the distillation recorded (the teacher, its rows) stays.
            // A stopped evaluation throws before this: its partial scores are never recorded.
            if (!opts.seconds) {
                writeFileSync(
                    file,
                    JSON.stringify(
                        {
                            ...(recorded ?? { ...result, at: new Date().toISOString() }),
                            // Who taught it as recorded; unknown, left out — evaluate()'s is empty, which a later eval took for an engine.
                            teacher,
                            student: result.student,
                            ...(result.reference ? { reference: result.reference } : {}),
                            evaluatedAt: new Date().toISOString(),
                        },
                        null,
                        2
                    )
                );
            }
        } finally {
            await Promise.all(browsers.map((b: GameBrowser): Promise<void> => b.close()));
            await daemon.stop();
        }
    });

layaCommand
    .command("list")
    .description("The fine-tuned checkpoints of every game; one that learnt its version before it was edited (or of a version gone) is marked stale: no play takes it")
    .action((): void => {
        const lib: Library = library(loadConfig());
        for (const id of lib.ids()) {
            const current: Set<string> = new Set(currentCheckpoints(lib, id).map((c: LayaCheckpoint): string => c.name));
            for (const c of layaCheckpoints(lib, id)) {
                const t: Record<string, unknown> = c.training ?? {};
                const after: { balanced?: number; per_action?: unknown } = (t.val_after ?? {}) as { balanced?: number; per_action?: unknown };
                console.log(
                    `${id.padEnd(12)} ${c.name.padEnd(22)} rows ${String(t.rows ?? "?")} | validation balanced accuracy ${after.balanced?.toFixed(3) ?? "?"} ${JSON.stringify(after.per_action ?? {})}` +
                        `${current.has(c.name) ? "" : " (stale: its version changed since, or is gone)"}`
                );
            }
        }
    });

layaCommand
    .command("serve")
    .description(
        "Serve over /v1/systemone, for these games (default: every game that has one), the checkpoint a Laya play takes: of the active version's checkpoints (else the newest checkpoint's version's), the one whose student played best when it was distilled — the newest when none was measured"
    )
    .argument("[games...]", "game ids")
    .option("--port <port>", "port", int("port", 1, 65_535))
    .action(async (games: string[], opts: { port?: number }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const checkpoints: Record<string, string> = checkpointsToServe(lib, games.length ? games : lib.ids());
        if (Object.keys(checkpoints).length === 0) {
            throw new Error("no game has a checkpoint: ibgamer laya distill <game>");
        }
        const port: number = opts.port ?? config.layaRuntime.port;
        // A distillation or an evaluation holds the port for hours, its server up only while its students play: a server
        // started here would stand where the next one is served. Refused (the lock is not taken: this is no such run).
        refuseHeldLayaPort(layaPortLockFile(lib, port), port);
        const handle: LayaServerHandle = await startLayaServer({ python: config.layaRuntime.python, port, checkpoints, onLine: (l: string): void => console.log(l) });
        // A Laya play looks for its server on IBGAMER_LAYA_PORT and takes this one when it holds the checkpoint it would load.
        console.log(`Laya serves ${handle.models.join(", ")} on ${handle.url} — to play with it: IBGAMER_ENGINE=laya IBGAMER_LAYA_PORT=${port} ibgamer play <game>`);
        const stop: () => void = (): void => {
            void handle.stop().finally((): never => process.exit(0));
        };
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
    });

const deviceCommand: Command = program.command("device").description("The Android emulator Android games are played on (android-app://<package>)");

deviceCommand
    .command("setup")
    .description(`Makes the game emulator (AVD ${GAME_AVD}: 720×1280, a Google APIs image this machine runs natively) when there is none`)
    .action((): void => {
        const made: MadeAvd = ensureGameAvd(requireSdk());
        console.log(`${made.created ? "made" : "already there:"} ${made.name} (${made.image.target} ${made.image.tag} ${made.image.abi}) at ${made.path}`);
        if (made.image.tag.includes("playstore")) {
            console.log("its image has the Play Store: adb cannot run as root on it, so its games play only live (install a Google APIs image to pause them)");
        }
    });

deviceCommand
    .command("start")
    .description("Boots the game emulator (made first when missing) and leaves it running: the games played next use it")
    .option("--headless", "no window")
    .action(async (opts: { headless?: boolean }): Promise<void> => {
        const sdk: AndroidSdk = requireSdk();
        const running: RunningEmulator | undefined = runningEmulators().find((e: RunningEmulator): boolean => e.avd === GAME_AVD);
        if (running) {
            console.log(`${GAME_AVD} is already running (${running.serial}, gRPC ${running.grpcPort})`);
            return;
        }
        ensureGameAvd(sdk);
        const started: number = Date.now();
        const emulator: RunningEmulator = await bootEmulator(sdk, { avd: GAME_AVD, headless: opts.headless === true });
        console.log(`${GAME_AVD} booted in ${Math.round((Date.now() - started) / 1000)} s (${emulator.serial}, gRPC ${emulator.grpcPort}); ibgamer device stop shuts it down`);
    });

deviceCommand
    .command("stop")
    .description("Shuts the game emulator down")
    .action(async (): Promise<void> => {
        const sdk: AndroidSdk = requireSdk();
        const running: RunningEmulator[] = runningEmulators().filter((e: RunningEmulator): boolean => e.avd === GAME_AVD);
        for (const emulator of running) {
            await stopEmulator(sdk, emulator);
            console.log(`${emulator.serial} shut down`);
        }
        if (running.length === 0) {
            console.log(`${GAME_AVD} is not running`);
        }
    });

deviceCommand
    .command("add")
    .description("Adds an Android game to the library from its APK: played on the game emulator, read by its screen, scored from its state")
    .argument("<apk>", "the game's APK (one file: an app split into several APKs is not taken)")
    .option("--goal <text>", "how the game is played, in its own words: the controls, the aim, what ends a game (left out: the trainer writes it at the first training)")
    .option("--id <id>", "the game's id in the library (default: from its name)")
    .option("--name <name>", "the game's name (default: the app's own)")
    .option("--score-label <text>", "what the score counts", "score")
    .option("--seconds <n>", "game time of a game", int("seconds", 5, 3_600), 60)
    .action(async (apk: string, opts: { goal?: string; id?: string; name?: string; scoreLabel: string; seconds: number }): Promise<void> => {
        const sdk: AndroidSdk = requireSdk();
        const file: string = path.resolve(apk);
        const info: ApkInfo = await readApk(sdk, file);
        if (!runsOn(info, hostAbi())) {
            console.log(`warning: its native code is built for ${info.abis.join(", ")}, not ${hostAbi()} — the game emulator may not run it`);
        }
        const name: string = opts.name ?? info.label ?? info.package.split(".").pop() ?? info.package;
        const id: string = opts.id ?? name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
        const lib: Library = library(loadConfig());
        if (lib.has(id) || lib.hasUserPart(id)) {
            throw new Error(`the library has ${id} already (or what a removed game left): --id another, or ibgamer library remove ${id}`);
        }
        const apkName: string = `${id}.apk`;
        const game: GameDefinition = {
            id,
            name,
            url: `android-app://${info.package}`,
            android: { apk: apkName, ...(info.activity ? { activity: info.activity } : {}) },
            goal: opts.goal ?? "",
            // A Unity (IL2CPP) game is read by its own objects; any other by its screen.
            perception: info.unity ? { adapter: Perception.UNITY } : { adapter: Perception.PIXELS, grid: { width: 48 } },
            bootMs: info.unity ? 6_000 : 3_000,
            score: { fromState: true, label: opts.scoreLabel },
            budgets: { gameSeconds: opts.seconds, episodes: 1 },
            preferredEngine: EngineKind.LAYA,
        };
        validateGame(game);
        lib.writeFile(id, apkName, readFileSync(file));
        lib.saveGame(game);
        console.log(
            `added ${id}: ${game.url}${info.activity ? ` (${info.activity})` : ""}, read by ${info.unity ? "its own objects (Unity)" : "its screen"}; train it with: ibgamer train ${id} --engine laya`
        );
    });

deviceCommand
    .command("score")
    .description("Writes an Android game's score reader: the trainer reads its screens' text and writes the expression that reads the score as the game shows it")
    .argument("<game>", "game id")
    .option("--work <dir>", "where the screens and the trainer's prompts go (default: a temporary folder)")
    .option("--headed", "show the browser window")
    .action(async (gameId: string, opts: { work?: string; headed?: boolean }): Promise<void> => {
        const config: GamerConfig = loadConfig();
        const lib: Library = library(config);
        const game: GameDefinition = lib.game(gameId);
        if (androidPackageOf(game.url) === undefined) {
            throw new Error(`${gameId} is not an Android game: a page's score is read by a page expression`);
        }
        const workDir: string = path.resolve(opts.work ?? mkdtempSync(path.join(tmpdir(), `ibgamer-score-${gameId}-`)));
        const daemon: DaemonHandle = await startDaemon(config, opts.headed);
        try {
            const written: WrittenScore = await new ScoreReaderWriter({
                openBrowser: (): GameBrowser => gameBrowser(daemon.baseUrl, lib),
                ask: (prompt: string, dir: string, signal?: AbortSignal): Promise<string> => askTrainer(config.trainer, prompt, dir, signal),
            }).write({ game, workDir, onLog: (line: string): void => console.log(line) });
            lib.saveGame({ ...game, score: { expression: written.expression, ocr: true, label: game.score.label, ...(game.score.max !== undefined ? { max: game.score.max } : {}) } });
            console.log(`${game.name}: score reader saved (screens: ${workDir})`);
        } finally {
            await daemon.stop();
        }
    });

deviceCommand
    .command("status")
    .description("The Android SDK, the game emulator, and the emulators running")
    .action((): void => {
        const found: { sdk?: AndroidSdk; missing?: string } = findSdk();
        if (!found.sdk) {
            console.log(`Android SDK: ${found.missing}`);
            return;
        }
        console.log(`Android SDK: ${found.sdk.root}`);
        const image: SystemImage | undefined = pickImage(systemImages(found.sdk));
        console.log(`system image for ${GAME_AVD}: ${image ? `${image.target} ${image.tag} ${image.abi}` : `none for ${hostAbi()} (install a Google APIs image)`}`);
        const avds: string = avdHome();
        console.log(`${GAME_AVD}: ${existsSync(path.join(avds, `${GAME_AVD}.ini`)) ? "made" : "not made yet (ibgamer device setup)"}`);
        const running: RunningEmulator[] = runningEmulators();
        console.log(running.length ? running.map((e: RunningEmulator): string => `running: ${e.avd} ${e.serial} (gRPC ${e.grpcPort})`).join("\n") : "no emulator running with a gRPC token");
    });

const lib: Command = program.command("library").description("The game library");

lib.command("list")
    .description("Every game, built-in and yours, with its active profile")
    .action((): void => {
        for (const g of library(loadConfig()).list()) {
            const results: string = g.results ? ` — mean ${g.results.mean} ${g.scoreLabel} (${g.results.gameSeconds} s games)` : "";
            console.log(`${g.id.padEnd(16)} ${g.name} [${g.source}, ${g.perception}] profile ${g.activeVersion ? `v${g.activeVersion}` : "none"} of ${g.versions}${results}`);
        }
    });

lib.command("show")
    .description("A game and its profile versions")
    .argument("<game>", "game id")
    .action((gameId: string): void => {
        const l: Library = library(loadConfig());
        const game: GameDefinition = l.game(gameId);
        console.log(JSON.stringify(game, null, 2));
        for (const p of l.profiles(gameId)) {
            const s: ProfileSummary = p;
            console.log(
                `${s.active ? "*" : " "} v${s.version} ${s.origin} ${s.createdAt.slice(0, 16)} [${s.source}]${s.results ? ` mean ${s.results.mean} (${s.results.gameSeconds} s)` : ""}${s.tests ? `, ${s.tests} tests` : ""}${s.note ? `\n      ${s.note.slice(0, 240)}` : ""}`
            );
        }
    });

lib.command("activate")
    .description("Make a profile version the one that plays")
    .argument("<game>", "game id")
    .argument("<version>", "version number", int("version", 1, 1_000_000))
    .action((gameId: string, version: number): void => {
        library(loadConfig()).setActive(gameId, version);
        console.log(`${gameId}: v${version} is active`);
    });

lib.command("import")
    .description("Add a game directory (game.json, profiles/, …) to your library")
    .argument("<dir>", "the game's directory")
    .option("--replace", "replace a game of yours with the same id")
    .action((dir: string, opts: { replace?: boolean }): void => {
        const game: GameDefinition = library(loadConfig()).importGame(path.resolve(dir), { replace: opts.replace });
        console.log(`imported ${game.id} (${game.name})`);
    });

lib.command("export")
    .description("Write a game with every profile version into one directory, to share it")
    .argument("<game>", "game id")
    .argument("<dir>", "target directory")
    .action((gameId: string, dir: string): void => {
        library(loadConfig()).exportGame(gameId, path.resolve(dir));
        console.log(`exported ${gameId} to ${path.resolve(dir)}`);
    });

lib.command("remove")
    .description("Remove your part of a game: a game you added entirely, a built-in one's trained versions")
    .argument("<game>", "game id")
    .action((gameId: string): void => {
        library(loadConfig()).removeUserPart(gameId);
        console.log(`removed your part of ${gameId}`);
    });

lib.command("push")
    .description(
        "Share games in the Hugging Face library (IBGAMER_HF_REPO): their definitions, profile versions and Laya's checkpoints of the versions they play, with the Hugging Face CLI (hf auth login)"
    )
    .argument("[games...]", "game ids (default: every game)")
    .option("--repo <id>", "the repo (default: IBGAMER_HF_REPO's, else ironbee-ai/ironbee-gamer-library)")
    .option("--public", "make the repo public when it is not there yet (default: private)")
    .action(async (games: string[], opts: { repo?: string; public?: boolean }): Promise<void> => {
        const l: Library = library(loadConfig());
        const ids: string[] = games.length ? games : l.ids();
        for (const id of ids) {
            l.game(id);
        }
        const source: HfSource = hfSource(process.env, { ...(opts.repo ? { repo: opts.repo } : {}) });
        const index: HfIndex = await pushGames(l, ids, {
            source,
            cli: process.env.IBGAMER_HF_CLI || "hf",
            ...(opts.public ? { makePublic: true } : {}),
            log: (line: string): void => console.log(line),
        });
        console.log(`${source.repo} holds ${index.games.length} games: ${index.games.map((g: HfGame): string => g.id).join(", ")}`);
    });

lib.command("pull")
    .description("Add games from the Hugging Face library (IBGAMER_HF_REPO), trained: each file checked against the repo's index")
    .argument("<games...>", "game ids")
    .option("--repo <id>", "the repo (default: IBGAMER_HF_REPO's, else ironbee-ai/ironbee-gamer-library)")
    .option("--revision <rev>", "a branch, tag or commit (default: main)")
    .option("--replace", "replace a game's own training here (versions or Laya checkpoints not pulled)")
    .action(async (games: string[], opts: { repo?: string; revision?: string; replace?: boolean }): Promise<void> => {
        const l: Library = library(loadConfig());
        const source: HfSource = hfSource(process.env, { ...(opts.repo ? { repo: opts.repo } : {}), ...(opts.revision ? { revision: opts.revision } : {}) });
        const shared: { index: HfIndex; commit: string } | undefined = await fetchIndex(source);
        if (!shared) {
            throw new Error(`${source.repo} holds no library yet (no index.json at ${source.revision})`);
        }
        const abort: AbortController = new AbortController();
        process.once("SIGINT", (): void => abort.abort());
        for (const id of games) {
            let shown: number = -1;
            await pullGame(l, source, shared, id, {
                ...(opts.replace ? { replace: true } : {}),
                signal: abort.signal,
                onProgress: (p: PullProgress): void => {
                    const pct: number = p.totalBytes ? Math.floor((100 * p.doneBytes) / p.totalBytes) : 100;
                    if (p.phase !== PullPhase.DOWNLOADING || pct >= shown + 10) {
                        shown = pct;
                        console.log(`${id}: ${p.phase} ${pct}% of ${Math.round(p.totalBytes / 1_000_000)} MB`);
                    }
                },
            });
        }
    });

lib.command("hf")
    .description("The games of the Hugging Face library (IBGAMER_HF_REPO), and what this library has of each")
    .option("--repo <id>", "the repo (default: IBGAMER_HF_REPO's, else ironbee-ai/ironbee-gamer-library)")
    .action(async (opts: { repo?: string }): Promise<void> => {
        const l: Library = library(loadConfig());
        const source: HfSource = hfSource(process.env, { ...(opts.repo ? { repo: opts.repo } : {}) });
        const shared: { index: HfIndex; commit: string } | undefined = await fetchIndex(source);
        if (!shared) {
            console.log(`${source.repo} holds no library yet`);
            return;
        }
        console.log(`${source.repo} at ${shared.commit.slice(0, 12)}, updated ${shared.index.updatedAt}`);
        for (const g of shared.index.games) {
            const plays: string = g.plays.map((p: { engine: string; live: boolean; version?: number; mean?: number }): string => `${p.engine}${p.live ? " live" : ""}${p.version !== undefined ? ` v${p.version}` : ""}${p.mean !== undefined ? ` ${Number.isInteger(p.mean) ? p.mean : p.mean.toFixed(1)}` : ""}`).join(", ");
            console.log(`${g.id.padEnd(16)} ${String(Math.round(g.size / 1_000_000)).padStart(5)} MB  ${localState(l, g).padEnd(9)} ${plays}`);
        }
    });

lib.command("games")
    .description("The games as JSON")
    .action((): void => {
        const l: Library = library(loadConfig());
        // Laya's mark by the checkpoints a play can take, as the UI's card: the library counts any checkpoint on disk.
        console.log(JSON.stringify(l.list().map((g: GameSummary): GameSummary => ({ ...g, hasLaya: currentCheckpoints(l, g.id).length > 0 })), null, 2));
    });

loadDotEnv();
program.parseAsync(process.argv).catch((err: unknown): void => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
});
