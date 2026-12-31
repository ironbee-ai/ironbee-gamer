/**
 * An Android game behind the same interface a browser game is played through (`GameBrowser`), on an emulator of the
 * DeviceHost's. What the browser's game tools do with a page, done to an app:
 *
 * - `open`: the app installed when missing (the game's APK), then a fresh start — its process gone, its data cleared,
 *   started again — as a page load on a clean origin is; `bootMs` of real time for it to come up.
 * - The clock: an app's time cannot be frozen as a page's is from outside (a paused VM catches its clocks up on resuming:
 *   +5084 ms after a 5 s pause; a process stopped between steps reads the time it was stopped: 8 s of 50 ms steps played
 *   15.6–18.3 s of game). Paused (`freezeClock`, the default), a Frida agent in the game's process gives it a virtual
 *   clock (clock-agent.ts): held while a decision is made, run for exactly a step's `advanceMs` at the game's own pace
 *   (40 × 50 ms played 2000 ms of game, measured). It needs adb as root (a Google APIs image) for Frida's server.
 *   Not replayed frame for frame: an app's random is its own, and there are no seeds. Live (`freezeClock: false`) the
 *   game runs on.
 * - Input: a click is a tap, a pointer a finger held down, keys the emulator's keys (by their DOM names), text typed.
 *   A page's expressions and elements (`holdFrom`, `typeFrom`, `clickOn`) have no app to act on: refused.
 * - Reading: the screen as pixel perception's colour grid (src/device/grid.ts) — the only perception an app has here.
 *   The score is the state's own (`fromState`): a page expression has nothing to read.
 */

import { writeFileSync } from "fs";
import { join } from "path";
import { RecordingStopped, GameBrowser } from "../devtools/client";
import { Adapter, androidPackageOf, ClickPoint, ScreenLine, SwipePath, DEFAULT_PIXEL_GRID_WIDTH, OpenRequest, OpenResult, PixelGrid, ProbeResult, ScoreReading, SpriteCropsResult, StepRequest, StepResult } from "../devtools/protocol";
import { Evaluator } from "../play/sandbox";
import { DeviceLease, DeviceHost } from "./host";
import { ScreenGrid, gridHeight, rgbToGrid } from "./grid";
import { RgbFrame, TouchPoint } from "./emulator";
import { attachClock, attachUnity, ensureFridaServer, GameClock, spawnWithClock, UnityReader } from "./frida";
import { ScreenText } from "./ocr";
import { encodePng } from "./png";
import { ScreenRecording } from "./video";
import { ScreenLook, screenLook } from "./ui-tree";

/** Keys Android has and a keyboard does not: sent as the system's own key events. */
const SYSTEM_KEYS: Record<string, string> = { Back: "BACK", Home: "HOME", Menu: "MENU", AppSwitch: "APP_SWITCH" };

/** The fingers a held pointer is (one per point held); a tap and a swipe are others, so neither lifts them. */
const POINTER_FINGERS: number[] = [0, 2, 3, 4, 5];
/** A swipe's fingers, one per path. */
const SWIPE_FINGER: number = 6;
/** A swipe moves its fingers once a frame. */
const SWIPE_FRAME_MS: number = 16;
const DEFAULT_SWIPE_MS: number = 150;
const TAP_FINGER: number = 1;
/** The thread a Unity game runs its frames, its scripts and its time on. */
const UNITY_MAIN_THREAD: string = "UnityMain";
/** How long a tap holds its finger down: three frames at 60 Hz. */
const TAP_MS: number = 50;
/** Frames are asked for this wide (the display's aspect kept), then averaged down into the grid: ~3 ms a read. */
const FRAME_WIDTH: number = 360;
/** The screen's text, for a score read off it: read this often (game time), and whenever a step asks. */
const OCR_EVERY_MS: number = 500;
/** The live view's frames, while a recording runs: one this often. */
const LIVE_FRAME_MS: number = 100;

/** A frame of the screen for the live view: a PNG and its size. */
export interface LiveFrame {
    png: Buffer;
    width: number;
    height: number;
}

export interface AndroidGameOptions {
    /** Where the live view's frames go while a recording runs (the UI's live hub). */
    onFrame?: (frame: LiveFrame) => void;
}
/** How long a fresh start may take to show the app's process. */
const PROCESS_WAIT_MS: number = 15_000;
/**
 * After a step's game time has run, a frame more for the game to draw it: the clock reaches the step's end in `advanceMs`
 * of real time, and the frame showing that moment comes at the next vsync.
 */
const FRAME_SETTLE_MS: number = 24;

function sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, Math.max(0, ms));
    });
}

export class AndroidGameError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AndroidGameError";
    }
}

export class AndroidGame implements GameBrowser {
    private lease: DeviceLease | undefined;
    private pkg: string | undefined;
    private grid: PixelGrid = { width: DEFAULT_PIXEL_GRID_WIDTH };
    private look: boolean = false;
    private frozen: boolean = true;
    private pid: number | undefined;
    private clock: GameClock | undefined;
    private score: Evaluator | undefined;
    private ocrWanted: boolean = false;
    private screenText: ScreenText | undefined;
    private lastText: ScreenLine[] | undefined;
    private lastTextAt: number = -Infinity;
    private unity: UnityReader | undefined;
    private unityWanted: boolean = false;
    private held: Set<string> = new Set();
    private pointersAt: ClickPoint[] = [];
    private display: { width: number; height: number } | undefined;
    /** Game time: what the steps advanced paused, the wall clock since the start live. */
    private gameMs: number = 0;
    private startedAt: number = 0;

    private pump: NodeJS.Timeout | undefined;
    private recording: ScreenRecording | undefined;

    /** `apkPath`: where a game's APK is (the library's file of the game), undefined when it is not there. */
    constructor(
        private readonly host: DeviceHost,
        private readonly apkPath: (gameId: string, apk: string) => string | undefined,
        private readonly options: AndroidGameOptions = {}
    ) {}

    private get device(): DeviceLease {
        if (!this.lease) {
            throw new AndroidGameError("no game is open on the device (game_open first)");
        }
        return this.lease;
    }

    async open(request: OpenRequest): Promise<OpenResult> {
        const pkg: string | undefined = androidPackageOf(request.url);
        if (!pkg) {
            throw new AndroidGameError(`not an Android game's address (android-app://<package>): ${request.url}`);
        }

        if (request.read !== undefined || (request.initScripts?.length ?? 0) > 0) {
            throw new AndroidGameError("an Android game has no page to run scripts in: it is read by its screen (pixel perception)");
        }
        this.lease ??= await this.host.acquire();
        const device: DeviceLease = this.lease;
        if (this.pkg && this.pkg !== pkg) {
            await this.leave();
        }
        this.pkg = pkg;
        this.grid = request.android?.grid ?? { width: DEFAULT_PIXEL_GRID_WIDTH };
        this.look = request.android?.look === true;
        // Its score expression, read over what the device reads (the raw input), with a memory for this game.
        this.score = request.score !== undefined ? new Evaluator(request.score) : undefined;
        this.ocrWanted = request.android?.ocr === true;
        this.lastText = undefined;
        this.lastTextAt = -Infinity;
        this.unityWanted = request.android?.reader === "unity";
        if (this.unityWanted && !device.rooted) {
            throw new AndroidGameError(`the emulator (${device.emulator.avd}) does not let adb run as root: a Unity game's objects are read through Frida, which needs it`);
        }
        this.frozen = request.freezeClock !== false;
        if (this.frozen && !device.rooted) {
            throw new AndroidGameError(
                `the emulator (${device.emulator.avd}) does not let adb run as root, so the game's clock cannot be held between steps: ` +
                    "play it live, or use a Google APIs image without the Play Store (ibgamer device setup)"
            );
        }
        await this.letGo();
        if (!(await device.adb.isInstalled(pkg))) {
            const apk: string | undefined = request.android?.apk ? this.apkPath(request.android.game, request.android.apk) : undefined;
            if (!apk) {
                throw new AndroidGameError(
                    `${pkg} is not installed on the emulator, and ${request.android?.apk ? `its APK (${request.android.apk}) is not in the game's folder` : "the game names no APK to install"}`
                );
            }
            await device.adb.install(apk);
        }
        this.display = await device.screen.size();
        if (this.frozen || this.unityWanted) {
            await ensureFridaServer(device.adb);
        }
        // Paused (not a Unity game: Unity's own pause holds that one, once it is up), Frida starts the app, its time held
        // before any of its code runs; else the launcher does.
        const spawned: boolean = this.frozen && !this.unityWanted;
        this.pid = undefined;
        if (spawned) {
            await device.adb.reset(pkg);
            const since: number = await device.adb.deviceTime();
            const started: { pid: number; clock: GameClock } = await spawnWithClock(device.emulator.serial, pkg, request.android?.activity);
            this.pid = started.pid;
            this.clock = started.clock;
            // As the launcher's start waits (am start -W): its first frame drawn — before it, the screen is Android's
            // starting window (Hopper's white one read as its game-over text).
            await device.adb.waitDisplayed(pkg, since);
        } else {
            await device.adb.freshStart(pkg, request.android?.activity);
        }
        this.startedAt = Date.now();
        this.gameMs = 0;
        const until: number = Date.now() + PROCESS_WAIT_MS;
        while (this.pid === undefined && Date.now() < until) {
            this.pid = await device.adb.pid(pkg);
            if (this.pid === undefined) {
                await sleep(100);
            }
        }
        if (this.pid === undefined) {
            throw new AndroidGameError(`${pkg} was started but its process never showed (it may have crashed on start)`);
        }
        const bootMs: number = Math.max(0, Math.round(request.bootMs ?? 0));
        if (this.clock) {
            // The boot in game time, as a page's: what the app loads comes in its own time meanwhile, and the game sees
            // exactly bootMs pass.
            await this.clock.advance(bootMs);
            await sleep(bootMs + FRAME_SETTLE_MS);
        } else {
            // Live, or a Unity game (held by Unity's own pause once it is up: see agents/unity.js): the boot in real time.
            await sleep(bootMs);
        }
        if (this.unityWanted) {
            this.unity = await attachUnity(device.emulator.serial, this.pid);
            if (this.frozen) {
                // Its game thread's time alone is held: Unity's frame pacer, on its other threads, waits for time to pass,
                // and with every thread held the main thread waited for good (Piggy Bash, once its game began).
                this.clock = await attachClock(device.emulator.serial, this.pid);
                if (!(await this.clock.onlyThread(UNITY_MAIN_THREAD))) {
                    throw new AndroidGameError(`no ${UNITY_MAIN_THREAD} thread in ${pkg}: its game time cannot be held (play it live)`);
                }
                await this.clock.hold();
            }
        }
        return { url: request.url, title: pkg };
    }

    async step(request: StepRequest): Promise<StepResult> {
        try {
            return await this.stepOn(request);
        } catch (err: unknown) {
            throw this.gone(err);
        }
    }

    /**
     * An error from the game's agents once its process is gone said as that: Frida's "script is destroyed" names no
     * reason, and the reason is the app's — it crashed, or Android stopped it as not responding (a busy machine).
     */
    private gone(err: unknown): unknown {
        const text: string = err instanceof Error ? err.message : String(err);
        return /script is destroyed|session is detached|process (is )?(gone|terminated)/i.test(text)
            ? new AndroidGameError(`${this.pkg ?? "the game"} is gone: it crashed, or Android stopped it as not responding (${text})`)
            : err;
    }

    private async stepOn(request: StepRequest): Promise<StepResult> {
        const device: DeviceLease = this.device;
        for (const field of ["holdFrom", "typeFrom", "clickOn"] as const) {
            if (request[field] !== undefined) {
                throw new AndroidGameError(`${field} acts on a page: an Android game has none (a tap is a click at a point of the screen)`);
            }
        }
        // Input first, the clock still held: the game reads it as its time goes on.
        if (request.hold !== undefined) {
            const wanted: Set<string> = new Set(request.hold);
            for (const key of [...this.held].filter((k: string): boolean => !wanted.has(k))) {
                await device.screen.key(key, "keyup");
                this.held.delete(key);
            }
            for (const key of [...wanted].filter((k: string): boolean => !this.held.has(k))) {
                await device.screen.key(key, "keydown");
                this.held.add(key);
            }
        }
        if (request.type !== undefined) {
            await device.adb.typeText(request.type);
        }
        for (const key of request.press ?? []) {
            if (SYSTEM_KEYS[key]) {
                await device.adb.keyEvent(SYSTEM_KEYS[key]);
            } else {
                await device.screen.key(key, "keypress");
            }
        }
        // A tap is down for a few frames, then up: a press and a release in one frame is no tap to a game that polls its
        // touches once a frame (Unity's Input System: Piggy Bash never started on one). Live, it is held TAP_MS of real time;
        // with the clock held, through the step's game time (TAP_MS of it at least) — events wait for game time to reach
        // them, and both read in one frame were no press there either.
        const tapAt: { x: number; y: number } | undefined = request.click !== undefined && request.click !== false ? this.at(request.click) : undefined;
        if (tapAt) {
            await device.screen.touch([{ id: TAP_FINGER, ...tapAt, down: true }]);
            if (!this.clock) {
                await sleep(TAP_MS);
                await device.screen.touch([{ id: TAP_FINGER, ...tapAt, down: false }]);
            }
        }
        if (request.pointer !== undefined) {
            await this.holdPointers(request.pointer === false ? [] : request.pointer === true ? [{ x: 0.5, y: 0.5 }] : Array.isArray(request.pointer) ? request.pointer : [request.pointer]);
        }
        await sleep(request.waitMs ?? 0);
        const advanceMs: number = Math.max(0, Math.round(request.advanceMs ?? 0));
        // The step's time: a tap's, a swipe's, then the rest. Held, each runs on the game's clock; live, in real time.
        let spent: number = 0;
        const run: (ms: number) => Promise<void> = async (ms: number): Promise<void> => {
            if (ms <= 0) {
                return;
            }
            if (this.clock) {
                await this.clock.advance(ms);
                await sleep(ms + FRAME_SETTLE_MS);
                this.gameMs += ms;
            } else {
                await sleep(ms);
            }
            spent += ms;
        };
        if (tapAt && this.clock) {
            // A tap: down for TAP_MS of game time, then up, and the rest of the step with the finger lifted — a button acts
            // on its release, and lifted only at the step's end, a menu's next screen came in the next step (BlastOff's
            // Play was tapped before it was there, the steps run back to back).
            await run(TAP_MS);
            await device.screen.touch([{ id: TAP_FINGER, ...tapAt, down: false }]);
        }
        if (request.swipe) {
            await this.swipe(Array.isArray(request.swipe) ? request.swipe : [request.swipe], run);
        }
        await run(advanceMs - spent);
        if (!this.clock) {
            this.gameMs = Date.now() - this.startedAt;
        }
        if (request.observe === false) {
            return { clockMs: this.gameMs };
        }
        try {
            const raw: unknown = this.look ? await this.lookAt() : this.unity ? await this.unity.dump() : await this.read();
            const text: ScreenLine[] | undefined = request.ocr || (this.ocrWanted && this.gameMs - this.lastTextAt >= OCR_EVERY_MS) ? await this.readText() : undefined;
            return { raw, clockMs: this.gameMs, ...(text ? { ocr: text } : {}), ...this.scoreOf(raw) };
        } catch (err: unknown) {
            return { clockMs: this.gameMs, readError: err instanceof Error ? err.message : String(err) };
        }
    }

    /** The screen's text now (the whole screen at its own size: a digit cut out alone was missed), kept for the score. */
    private async readText(): Promise<ScreenLine[]> {
        const display: { width: number; height: number } = this.display ?? (await this.device.screen.size());
        this.screenText ??= new ScreenText();
        this.lastText = await this.screenText.read(encodePng(await this.device.screen.rgb(display.width, display.height)));
        this.lastTextAt = this.gameMs;
        return this.lastText;
    }

    /** The score expression's reading of a raw input: `{ score }`, or `{ scoreError }` (none without an expression). */
    private scoreOf(raw: unknown): { score?: ScoreReading; scoreError?: string } {
        if (!this.score || this.look) {
            return {};
        }
        try {
            const value: unknown = this.score.value(raw, this.lastText);
            return { score: value !== null && typeof value === "object" ? (value as ScoreReading) : { score: Number(value) || 0 } };
        } catch (err: unknown) {
            return { scoreError: err instanceof Error ? err.message : String(err) };
        }
    }

    /** The screen as the colour grid. */
    private async read(): Promise<ScreenGrid> {
        const display: { width: number; height: number } = this.display ?? (await this.device.screen.size());
        const frameHeight: number = Math.round((FRAME_WIDTH * display.height) / display.width);
        const frame: RgbFrame = await this.device.screen.rgb(FRAME_WIDTH, frameHeight);
        if (frame.data.length < frame.width * frame.height * 3) {
            throw new AndroidGameError(`the emulator sent a frame of ${frame.data.length} bytes for ${frame.width}×${frame.height}`);
        }
        return rgbToGrid(frame, display, this.grid.width, this.grid.height ?? gridHeight(Math.round(this.grid.width), display.width, display.height));
    }

    /** The screen for finding the way in: Android's views' text and where a tap can aim. */
    private async lookAt(): Promise<ScreenLook> {
        const display: { width: number; height: number } = this.display ?? (await this.device.screen.size());
        return screenLook(await this.device.adb.uiDump(), display);
    }

    /** A point given as fractions of the screen, in the display's pixels. */
    private at(point: true | ClickPoint): { x: number; y: number } {
        const display: { width: number; height: number } = this.display ?? { width: 720, height: 1280 };
        const p: ClickPoint = point === true ? { x: 0.5, y: 0.5 } : point;
        const clamp: (v: number) => number = (v: number): number => Math.min(1, Math.max(0, v));
        return { x: clamp(p.x) * (display.width - 1), y: clamp(p.y) * (display.height - 1) };
    }

    /** These fingers held (none: all lifted): a finger already down moves to its new point, one no longer named lifts. */
    private async holdPointers(points: ClickPoint[]): Promise<void> {
        const wanted: ClickPoint[] = points.slice(0, POINTER_FINGERS.length);
        const touches: TouchPoint[] = [
            ...wanted.map((p: ClickPoint, i: number): TouchPoint => ({ id: POINTER_FINGERS[i], ...this.at(p), down: true })),
            ...this.pointersAt.slice(wanted.length).map((p: ClickPoint, i: number): TouchPoint => ({ id: POINTER_FINGERS[wanted.length + i], ...this.at(p), down: false })),
        ];
        if (touches.length > 0) {
            await this.device.screen.touch(touches);
        }
        this.pointersAt = wanted;
    }

    private async liftPointer(): Promise<void> {
        await this.holdPointers([]);
    }

    /**
     * Fingers drawn along their paths at once, a frame (16 ms) at a time over the longest path's time, then lifted: the
     * game sees the moves as it would a finger's, at that speed (held, each frame runs on the game's clock).
     */
    private async swipe(paths: SwipePath[], run: (ms: number) => Promise<void>): Promise<void> {
        const ms: number = Math.max(...paths.map((p: SwipePath): number => p.ms ?? DEFAULT_SWIPE_MS));
        const frames: number = Math.max(2, Math.round(ms / SWIPE_FRAME_MS));
        const at: (p: SwipePath, f: number) => { x: number; y: number } = (p: SwipePath, f: number): { x: number; y: number } =>
            this.at({ x: p.from.x + ((p.to.x - p.from.x) * f) / frames, y: p.from.y + ((p.to.y - p.from.y) * f) / frames });
        for (let f: number = 0; f <= frames; f++) {
            await this.device.screen.touch(paths.map((p: SwipePath, i: number): TouchPoint => ({ id: SWIPE_FINGER + i, ...at(p, f), down: true })));
            if (f < frames) {
                await run(ms / frames);
            }
        }
        await this.device.screen.touch(paths.map((p: SwipePath, i: number): TouchPoint => ({ id: SWIPE_FINGER + i, ...at(p, frames), down: false })));
    }

    /** Every key let go and the finger lifted. */
    private async letGo(): Promise<void> {
        for (const key of this.held) {
            await this.device.screen.key(key, "keyup").catch((): void => undefined);
        }
        this.held.clear();
        await this.liftPointer().catch((): void => undefined);
    }

    probe(): Promise<ProbeResult> {
        const display: { width: number; height: number } = this.display ?? { width: 0, height: 0 };
        return Promise.resolve({
            title: this.pkg ?? "",
            url: this.pkg ? `android-app://${this.pkg}` : "",
            viewport: display,
            canvases: [{ width: display.width, height: display.height, box: { x: 0, y: 0, ...display } }],
            calls: {},
            engines: [],
            suggested: Adapter.PIXELS,
            bodyText: "",
        });
    }

    spriteCrops(): Promise<SpriteCropsResult> {
        return Promise.resolve({ crops: {} });
    }

    /** The screen for an engine that takes pictures: an RGB frame `width` across (the display's aspect), as a PNG. */
    async screenImage(width: number): Promise<Buffer | undefined> {
        const display: { width: number; height: number } = this.display ?? (await this.device.screen.size());
        return encodePng(await this.device.screen.rgb(width, Math.round((width * display.height) / display.width)));
    }

    async screenshot(dir: string, name: string): Promise<string | undefined> {
        const file: string = join(dir, `${name.replace(/[^A-Za-z0-9._-]/g, "_")}.png`);
        writeFileSync(file, await this.device.screen.png());
        return file;
    }

    /**
     * The video (the emulator's own recording, into `outputDir`) and the live view (a frame of the screen every
     * LIVE_FRAME_MS, to `onFrame`) while it runs.
     */
    async startRecording(outputDir?: string): Promise<void> {
        if (outputDir && !this.recording && this.lease && this.display) {
            const recording: ScreenRecording = new ScreenRecording(this.lease.adb, outputDir, this.display);
            await recording.start();
            this.recording = recording;
        }
        const onFrame: ((frame: LiveFrame) => void) | undefined = this.options.onFrame;
        if (!onFrame || this.pump) {
            return;
        }
        let busy: boolean = false;
        this.pump = setInterval((): void => {
            const lease: DeviceLease | undefined = this.lease;
            if (busy || !lease || !this.display) {
                return;
            }
            busy = true;
            const height: number = Math.round((FRAME_WIDTH * this.display.height) / this.display.width);
            lease.screen
                .rgb(FRAME_WIDTH, height)
                .then((frame: RgbFrame): void => onFrame({ png: encodePng(frame), width: frame.width, height: frame.height }))
                .catch((): void => undefined)
                .finally((): void => {
                    busy = false;
                });
        }, LIVE_FRAME_MS);
        this.pump.unref();
        return Promise.resolve();
    }

    async stopRecording(): Promise<RecordingStopped> {
        if (this.pump) {
            clearInterval(this.pump);
            this.pump = undefined;
        }
        const recording: ScreenRecording | undefined = this.recording;
        this.recording = undefined;
        return recording ? recording.stop() : {};
    }

    /**
     * The game gone from the screen: the app stopped first, then its agents let go. Never throws. (Detached first, the
     * hooks were taken out under a thread inside one: Hopper's RenderThread died of a SIGSEGV as the game closed.)
     */
    private async leave(): Promise<void> {
        await this.letGo().catch((): void => undefined);
        if (this.pkg) {
            await this.device.adb.stopApp(this.pkg).catch((): void => undefined);
        }
        for (const agent of [this.clock, this.unity]) {
            await agent?.detach().catch((): void => undefined);
        }
        this.clock = undefined;
        this.unity = undefined;
        this.pid = undefined;
    }

    async close(): Promise<void> {
        await this.stopRecording();
        this.screenText?.close();
        this.screenText = undefined;
        if (!this.lease) {
            return;
        }
        await this.leave();
        this.lease.release();
        this.lease = undefined;
        this.pkg = undefined;
    }
}
