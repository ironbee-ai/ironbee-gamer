/**
 * Everything the pages show, in one store outside React: a part redraws only when what it reads changed — a game played
 * brings a new reading many times a second, and the search opens over a page that stays as it is.
 */

import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api, words, type Detail, type Engine, type Game, type Pace, type Run, type RunKind, type Status, type TestSettings, type Tick } from "@/lib/api";
import { fallbackEngine, usualEngine } from "@/lib/play";
import { go, readRoute, type Route } from "@/lib/route";

export type DialogName = "add" | "train" | "test";
/** How a game is played from its page. `engine`, `version`, `pace` unset: as the game is usually played. */
export interface Setup { engine?: Engine; pace?: Pace; version?: number; seconds?: number; episodes?: number; seed?: string }

export interface State {
    route: Route;
    loaded: boolean;
    /** The server has not answered: it is asked again. */
    offline: boolean;
    games: Game[];
    details: Record<string, Detail>;
    status: Status | null;
    settings: TestSettings;
    runs: Run[];
    /** The run in progress, or the last one this page saw end until it is dismissed. */
    run: Run | null;
    tick: Tick | null;
    /** A picture of the run has come. */
    seen: boolean;
    /** The run asked to stop: it ends once what it is doing lets go (a page still loading). */
    stopping: string | null;
    /** The game whose play was asked for, until its run is there. */
    starting: string | null;
    dialog: { name: DialogName; game: string } | null;
    search: boolean;
    setups: Record<string, Setup>;
}

let state: State = {
    route: readRoute(), loaded: false, offline: false, games: [], details: {}, status: null, settings: { lowFaults: false }, runs: [], run: null, tick: null, seen: false, stopping: null, starting: null, dialog: null, search: false, setups: {},
};
const listeners: Set<() => void> = new Set();

export const get = (): State => state;
export function set(part: Partial<State>): void {
    state = { ...state, ...part };
    listeners.forEach((l: () => void): void => l());
}
const subscribe = (l: () => void): (() => void) => {
    listeners.add(l);
    return (): void => void listeners.delete(l);
};
/** What `pick` reads of the store; it must give the same value while nothing it reads changed. */
export const useStore = <T>(pick: (s: State) => T): T => useSyncExternalStore(subscribe, (): T => pick(state));

export const isRunning = (s: State): boolean => s.run?.status === "running";
export const complain = (err: unknown): void => void toast.error(words(err));

const recall = (key: string): string | null => {
    try {
        return localStorage.getItem(`ibgamer.${key}`);
    } catch {
        return null;
    }
};
const remember = (key: string, value: string): void => {
    try {
        localStorage.setItem(`ibgamer.${key}`, value);
    } catch {
        // Storage is off: nothing is remembered.
    }
};
/** The notes last written for a game's trainer, on this browser. */
export const noteOf = (id: string): string => recall(`trainNote.${id}`) ?? "";
export const keepNote = (id: string, note: string): void => remember(`trainNote.${id}`, note);

// ---------- reading ----------

export async function loadGames(): Promise<void> {
    const { games } = await api<{ games: Game[] }>("GET", "/api/games");
    set({ games });
}
export async function loadRuns(): Promise<void> {
    const { runs } = await api<{ runs: Run[] }>("GET", "/api/runs");
    set({ runs });
}
export async function loadStatus(): Promise<void> {
    set({ status: await api<Status>("GET", "/api/status") });
}
export async function loadDetail(id: string): Promise<void> {
    const detail: Detail = await api<Detail>("GET", `/api/games/${encodeURIComponent(id)}`);
    set({ details: { ...state.details, [id]: detail } });
}
async function loadSettings(): Promise<void> {
    const { tests } = await api<{ tests: TestSettings }>("GET", "/api/settings");
    set({ settings: tests });
}
/** The library changed (a version trained, a game added): the lists, and the games opened before. */
async function refresh(): Promise<void> {
    await Promise.all([loadGames(), loadRuns(), loadStatus(), ...Object.keys(state.details).map(loadDetail)]);
}

// ---------- the live view ----------

/** The last picture that came, as it came: drawn again when the page of its game is opened. */
let lastFrame: ArrayBuffer | null = null;
const screens: Set<(frame: ArrayBuffer) => void> = new Set();
export function watchFrames(draw: (frame: ArrayBuffer) => void): () => void {
    screens.add(draw);
    if (lastFrame && state.run) {
        draw(lastFrame);
    }
    return (): void => void screens.delete(draw);
}

/** Readings come faster than a screen draws: the last one of each drawn frame is shown. */
let nextTick: Tick | null = null;
function takeTick(tick: Tick): void {
    if (!nextTick) {
        requestAnimationFrame((): void => {
            set({ tick: nextTick });
            nextTick = null;
        });
    }
    nextTick = tick;
}

function ended(run: Run): void {
    const name: string = run.gameName;
    if (run.status === "failed") {
        toast.error(`${name}: ${run.error ?? run.phase}`);
    } else if (run.status === "done") {
        toast.success({ play: `${name} has been played`, train: `Training of ${name} is done`, distill: `Laya has learnt ${name}`, test: `Test of ${name} is done` }[run.kind]);
    }
}

function takeRun(run: Run | null, hello: boolean): void {
    if (!run) {
        return;
    }
    const before: Run | null = state.run;
    const running: boolean = run.status === "running";
    if (hello && !running && before?.id !== run.id) {
        // The last run of an earlier visit: listed, not shown as this page's own.
        if (before?.status === "running") {
            set({ run: null, tick: null });
        }
        return;
    }
    if (running && before?.id !== run.id) {
        lastFrame = null;
        set({ run, tick: null, seen: false });
        return;
    }
    set({ run, runs: state.runs.map((r: Run): Run => (r.id === run.id ? run : r)) });
    if (!running && before?.id === run.id && before.status === "running") {
        ended(run);
        refresh().catch((): void => undefined);
    }
}

type Message =
    | { type: "hello" | "run"; run: Run | null }
    | { type: "phase"; id: string; phase: string; phaseAt: number }
    | { type: "progress"; id: string; progress: Run["progress"] }
    | { type: "log"; id: string; line: string }
    | { type: "tick"; id: string; tick: Tick }
    | { type: "library" }
    | { type: "settings" };

function take(message: Message): void {
    const run: Run | null = state.run;
    switch (message.type) {
        case "hello":
        case "run":
            takeRun(message.run, message.type === "hello");
            break;
        case "phase":
            if (run?.id === message.id) {
                set({ run: { ...run, phase: message.phase, phaseAt: message.phaseAt } });
            }
            break;
        case "progress":
            if (run?.id === message.id) {
                set({ run: { ...run, progress: message.progress } });
            }
            break;
        case "log":
            if (run?.id === message.id) {
                set({ run: { ...run, log: [...(run.log ?? []), message.line] } });
            }
            break;
        case "tick":
            if (run?.id === message.id) {
                takeTick(message.tick);
            }
            break;
        case "library":
            refresh().catch((): void => undefined);
            break;
        case "settings":
            Promise.all([loadSettings(), loadRuns()]).catch((): void => undefined);
            break;
    }
}

function connect(): void {
    const ws: WebSocket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
    ws.binaryType = "arraybuffer";
    ws.onopen = (): void => {
        if (state.offline) {
            set({ offline: false });
            refresh().catch((): void => undefined);
        }
    };
    ws.onmessage = (event: MessageEvent): void => {
        if (typeof event.data === "string") {
            take(JSON.parse(event.data) as Message);
            return;
        }
        if (isRunning(state)) {
            lastFrame = event.data as ArrayBuffer;
            if (!state.seen) {
                set({ seen: true });
            }
            screens.forEach((draw: (frame: ArrayBuffer) => void): void => draw(event.data as ArrayBuffer));
        }
    };
    ws.onclose = (): void => {
        if (!state.offline) {
            set({ offline: true });
        }
        setTimeout(connect, 1_500);
    };
}

let started: boolean = false;
export function start(): void {
    if (started) {
        return;
    }
    started = true;
    addEventListener("hashchange", (): void => {
        const route: Route = readRoute();
        if (route.page !== state.route.page || route.id !== state.route.id) {
            document.querySelector("[data-scroll]")?.scrollTo(0, 0);
        }
        set({ route });
    });
    addEventListener("keydown", (e: KeyboardEvent): void => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            set({ search: !state.search });
        }
    });
    Promise.all([loadGames(), loadRuns(), loadSettings()])
        .catch(complain)
        .finally((): void => {
            set({ loaded: true });
            connect();
        });
    loadStatus().catch((): void => undefined);
    setInterval((): void => void loadStatus().catch((): void => undefined), 30_000);
}

// ---------- doing ----------

export const setupOf = (s: State, id: string): Setup => s.setups[id] ?? {};
export function setSetup(id: string, part: Setup): void {
    if (part.engine) {
        remember("engine", part.engine);
    }
    set({ setups: { ...state.setups, [id]: { ...state.setups[id], ...part } } });
}
/** The engine wanted for a game: picked on its page, else the game's own, else the last one picked for any. */
export function wantedEngine(s: State, id: string): Engine {
    const d: Detail | undefined = s.details[id];
    return setupOf(s, id).engine ?? usualEngine(d) ?? (recall("engine") as Engine | null) ?? s.status?.defaultEngine ?? "laya";
}

async function begin(body: Record<string, unknown>): Promise<boolean> {
    try {
        const { run } = await api<{ run: Run }>("POST", "/api/runs", body);
        set({ dialog: null });
        // The websocket usually brings it first, and newer: that copy stays.
        if (state.run?.id !== run.id) {
            takeRun(run, false);
        }
        go({ page: "game", id: run.gameId });
        return true;
    } catch (err: unknown) {
        complain(err);
        return false;
    }
}

export async function play(id: string): Promise<void> {
    set({ starting: id });
    await playNow(id).finally((): void => set({ starting: null }));
}
async function playNow(id: string): Promise<void> {
    try {
        if (!state.details[id]) {
            await loadDetail(id);
        }
    } catch (err: unknown) {
        complain(err);
        return;
    }
    const s: Setup = setupOf(state, id);
    const d: Detail = state.details[id];
    const { engine, pace } = fallbackEngine(d, state.status, wantedEngine(state, id), s.pace);
    if (!d.active) {
        go({ page: "game", id });
        toast.info(`${d.game.name} is not trained yet. Train it first, then it can play.`);
        return;
    }
    await begin({ gameId: id, engine, pace, version: s.version, episodes: s.episodes, gameSeconds: s.seconds, seed: s.seed });
}
export const train = (body: { gameId: string; engine: Engine; iterations: number; live: boolean; note?: string; version?: number }): Promise<boolean> => begin({ kind: "train", ...body });
export const distill = (gameId: string, version?: number): Promise<boolean> => begin({ kind: "distill", gameId, rounds: 1, version });
export const test = (body: { gameId: string; cases?: number; gameSeconds?: number; seed?: number; version?: number }): Promise<boolean> => begin({ kind: "test", ...body });
export function stop(): void {
    set({ stopping: state.run?.id ?? null });
    api("POST", "/api/runs/stop").catch((err: unknown): void => {
        set({ stopping: null });
        complain(err);
    });
}
export const dismiss = (): void => set({ run: null, tick: null, seen: false });
export async function useVersion(id: string, version: number): Promise<void> {
    try {
        await api("POST", `/api/games/${encodeURIComponent(id)}/active`, { version });
        setSetup(id, { version: undefined });
        await Promise.all([loadGames(), loadDetail(id)]);
    } catch (err: unknown) {
        complain(err);
    }
}
export async function setLowFaults(on: boolean): Promise<void> {
    set({ settings: { lowFaults: on } });
    try {
        await api("POST", "/api/settings", { tests: { lowFaults: on } });
        await loadRuns();
    } catch (err: unknown) {
        set({ settings: { lowFaults: !on } });
        complain(err);
    }
}
export const doing: Record<RunKind, string> = { play: "Playing", train: "Training", distill: "Teaching Laya", test: "Testing" };
