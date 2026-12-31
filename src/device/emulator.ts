/**
 * The Android emulator: booted here for the games (gRPC on, behind a token, on 127.0.0.1 only), and driven over
 * its gRPC service — a frame read in ~3 ms at 360×640 RGB, a touch sent in ~1 ms (measured 2026-10-21 on an M4
 * Max), where adb's screencap took ~210 ms and `input tap` ~28 ms and cannot hold a finger down. DevTools' own
 * Android tools go through adb, and boot an emulator with neither gRPC nor snapshots: this process drives it.
 */

import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { ChildProcess, spawn } from "child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from "fs";
import { createServer, Server } from "net";
import { homedir, tmpdir, userInfo } from "os";
import { join } from "path";
import { Adb, execAdb } from "./adb";
import { AndroidSdk } from "./sdk";

export interface RunningEmulator {
    pid: number;
    /** adb's serial: `emulator-<console port>`. */
    serial: string;
    grpcPort: number;
    /** The bearer token its gRPC service asks for (`-grpc-use-token`). */
    token: string;
    avd: string;
    /** Booted by this process (shut down when it is done), or one it found running. */
    owned: boolean;
}

/** Where a running emulator writes its discovery file (`pid_<pid>.ini`: its ports, its gRPC token). */
export function discoveryDirs(env: NodeJS.ProcessEnv = process.env): string[] {
    const dirs: string[] = [];
    if (process.platform === "darwin") {
        dirs.push(join(homedir(), "Library", "Caches", "TemporaryItems", "avd", "running"));
    }
    if (process.platform === "win32") {
        dirs.push(join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Temp", "avd", "running"));
    }
    if (env.XDG_RUNTIME_DIR) {
        dirs.push(join(env.XDG_RUNTIME_DIR, "avd", "running"));
    }
    dirs.push(join(tmpdir(), `android-${userInfo().username}`, "avd", "running"));
    return dirs;
}

/** A discovery file's fields. */
export function parseDiscovery(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of text.split(/\r?\n/)) {
        const i: number = line.indexOf("=");
        if (i > 0) {
            out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
        }
    }
    return out;
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/** The emulator a discovery file describes, when it serves gRPC with a token and still runs. */
export function emulatorFromDiscovery(fields: Record<string, string>, pid: number): RunningEmulator | undefined {
    const port: number = Number(fields["grpc.port"]);
    const consolePort: number = Number(fields["port.serial"]);
    const token: string | undefined = fields["grpc.token"];
    if (!token || !Number.isInteger(port) || !Number.isInteger(consolePort)) {
        return undefined;
    }
    return { pid, serial: `emulator-${consolePort}`, grpcPort: port, token, avd: fields["avd.id"] ?? fields["avd.name"] ?? "", owned: false };
}

/** Emulators running on this machine whose gRPC can be reached with a token (booted with `-grpc-use-token`). */
export function runningEmulators(env: NodeJS.ProcessEnv = process.env): RunningEmulator[] {
    const found: RunningEmulator[] = [];
    for (const dir of discoveryDirs(env)) {
        let names: string[] = [];
        try {
            names = readdirSync(dir);
        } catch {
            continue;
        }
        for (const name of names) {
            const m: RegExpExecArray | null = /^pid_(\d+)\.ini$/.exec(name);
            if (!m || !alive(Number(m[1]))) {
                continue;
            }
            try {
                const emulator: RunningEmulator | undefined = emulatorFromDiscovery(parseDiscovery(readFileSync(join(dir, name), "utf8")), Number(m[1]));
                if (emulator) {
                    found.push(emulator);
                }
            } catch {
                // Written as we read it: the next look finds it whole.
            }
        }
    }
    return found;
}

async function freePort(): Promise<number> {
    return new Promise<number>((resolve: (port: number) => void, reject: (err: Error) => void): void => {
        const server: Server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", (): void => {
            const address: unknown = server.address();
            const port: number = typeof address === "object" && address !== null ? (address as { port: number }).port : 0;
            server.close((): void => resolve(port));
        });
    });
}

function sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve: () => void): void => {
        setTimeout(resolve, ms);
    });
}

function tail(file: string): string {
    try {
        return readFileSync(file, "utf8").slice(-1500).trim();
    } catch {
        return "";
    }
}

export interface BootOptions {
    avd: string;
    /** No window (the live view and the videos still show the screen). */
    headless?: boolean;
    timeoutMs?: number;
}

/**
 * Boots the AVD, cold (no snapshot loaded or saved: every boot the same), gRPC on a free port behind a token, and
 * waits until Android has booted.
 */
export async function bootEmulator(sdk: AndroidSdk, options: BootOptions): Promise<RunningEmulator> {
    const timeoutMs: number = options.timeoutMs ?? 240_000;
    const grpcPort: number = await freePort();
    const log: string = join(tmpdir(), `ibgamer-emulator-${process.pid}-${grpcPort}.log`);
    const fd: number = openSync(log, "w");
    const args: string[] = ["-avd", options.avd, "-grpc", String(grpcPort), "-grpc-use-token", "-no-snapshot", "-no-boot-anim", "-no-audio"];
    if (options.headless) {
        args.push("-no-window");
    }
    // Its own process group, not waited for: it outlives the command that booted it, for the next one to play on.
    const child: ChildProcess = spawn(sdk.emulator, args, { stdio: ["ignore", fd, fd], detached: true });
    child.unref();
    closeSync(fd);
    let exited: string | undefined;
    child.once("exit", (code: number | null, signal: string | null): void => {
        exited = `exited (${signal ?? `code ${code}`})`;
    });
    child.once("error", (err: Error): void => {
        exited = err.message;
    });
    const fail: (why: string) => Error = (why: string): Error => {
        if (child.exitCode === null) {
            child.kill();
        }
        const last: string = tail(log);
        return new Error(`the emulator (${options.avd}) ${why}${last ? `: ${last}` : ""}`);
    };
    const deadline: number = Date.now() + timeoutMs;
    let emulator: RunningEmulator | undefined;
    while (!emulator) {
        if (exited) {
            throw fail(exited);
        }
        if (Date.now() > deadline) {
            throw fail(`did not start in ${Math.round(timeoutMs / 1000)} s`);
        }
        for (const dir of discoveryDirs()) {
            const file: string = join(dir, `pid_${child.pid}.ini`);
            if (existsSync(file)) {
                try {
                    emulator = emulatorFromDiscovery(parseDiscovery(readFileSync(file, "utf8")), child.pid ?? 0);
                } catch {
                    emulator = undefined;
                }
            }
        }
        if (!emulator) {
            await sleep(250);
        }
    }
    const adb: Adb = new Adb(emulator.serial, execAdb(sdk.adb));
    await adb.exec(["wait-for-device"], Math.max(1_000, deadline - Date.now())).catch((err: Error): never => {
        throw fail(`never reached adb: ${err.message}`);
    });
    while (!(await adb.bootCompleted())) {
        if (exited) {
            throw fail(exited);
        }
        if (Date.now() > deadline) {
            throw fail(`did not finish booting in ${Math.round(timeoutMs / 1000)} s`);
        }
        await sleep(1_000);
    }
    return { ...emulator, owned: true };
}

/** Shuts an emulator down (adb's `emu kill`, then the process). */
export async function stopEmulator(sdk: AndroidSdk, emulator: RunningEmulator): Promise<void> {
    await new Adb(emulator.serial, execAdb(sdk.adb)).exec(["emu", "kill"], 15_000).catch((): string => "");
    for (let i: number = 0; i < 40 && alive(emulator.pid); i++) {
        await sleep(250);
    }
    if (alive(emulator.pid)) {
        process.kill(emulator.pid, "SIGKILL");
    }
}

/** A frame, 3 bytes a pixel, row by row. */
export interface RgbFrame {
    width: number;
    height: number;
    data: Buffer;
}

export interface TouchPoint {
    /** Which finger: the same id moves or lifts it. */
    id: number;
    /** Device pixels. */
    x: number;
    y: number;
    /** False lifts the finger. */
    down: boolean;
}

/** What the game needs of the emulator: its screen, touches and keys. */
export interface DeviceScreen {
    /** The display's own size (device pixels): where a touch lands. */
    size(): Promise<{ width: number; height: number }>;
    /** A frame scaled to fit the size given (the display's aspect kept), RGB. */
    rgb(width: number, height: number): Promise<RgbFrame>;
    png(): Promise<Buffer>;
    touch(points: TouchPoint[]): Promise<void>;
    /** A key by its DOM name ("Enter", "ArrowLeft", "a"): pressed and released, or held down / let go. */
    key(key: string, type: "keydown" | "keyup" | "keypress"): Promise<void>;
    close(): void;
}

type Callback<T> = (err: grpc.ServiceError | null, value: T) => void;
type Unary<Req, Res> = (request: Req, metadata: grpc.Metadata, callback: Callback<Res>) => void;

interface ControllerClient extends grpc.Client {
    getScreenshot: Unary<Record<string, unknown>, { format: { width: number; height: number }; image: Buffer }>;
    sendTouch: Unary<Record<string, unknown>, unknown>;
    sendKey: Unary<Record<string, unknown>, unknown>;
    getStatus: Unary<Record<string, unknown>, { hardwareConfig?: { entry?: Array<{ key: string; value: string }> } }>;
}

/** The emulator's gRPC service (`android.emulation.control.EmulatorController`). */
export class EmulatorControl implements DeviceScreen {
    private readonly client: ControllerClient;
    private readonly metadata: grpc.Metadata = new grpc.Metadata();
    private displaySize: { width: number; height: number } | undefined;

    constructor(sdk: AndroidSdk, emulator: RunningEmulator) {
        const definition: protoLoader.PackageDefinition = protoLoader.loadSync(sdk.proto, {
            includeDirs: [sdk.protoDir],
            keepCase: true,
            enums: String,
            longs: Number,
            defaults: true,
        });
        const loaded: any = grpc.loadPackageDefinition(definition);
        const Controller: new (address: string, credentials: grpc.ChannelCredentials, options: object) => ControllerClient =
            loaded.android.emulation.control.EmulatorController;
        this.client = new Controller(`127.0.0.1:${emulator.grpcPort}`, grpc.credentials.createInsecure(), {
            "grpc.max_receive_message_length": 64 << 20,
        });
        this.metadata.add("authorization", `Bearer ${emulator.token}`);
    }

    private call<Req, Res>(method: Unary<Req, Res>, request: Req, timeoutMs: number = 10_000): Promise<Res> {
        return new Promise<Res>((resolve: (value: Res) => void, reject: (err: Error) => void): void => {
            const timer: NodeJS.Timeout = setTimeout((): void => reject(new Error(`the emulator's gRPC did not answer in ${timeoutMs} ms`)), timeoutMs);
            method.call(this.client, request, this.metadata, (err: grpc.ServiceError | null, value: Res): void => {
                clearTimeout(timer);
                if (err) {
                    reject(new Error(`the emulator's gRPC: ${err.details || err.message}`));
                } else {
                    resolve(value);
                }
            });
        });
    }

    async size(): Promise<{ width: number; height: number }> {
        if (!this.displaySize) {
            const status: { hardwareConfig?: { entry?: Array<{ key: string; value: string }> } } = await this.call(this.client.getStatus, {});
            const entries: Map<string, string> = new Map((status.hardwareConfig?.entry ?? []).map((e: { key: string; value: string }): [string, string] => [e.key, e.value]));
            const width: number = Number(entries.get("hw.lcd.width"));
            const height: number = Number(entries.get("hw.lcd.height"));
            if (!(width > 0 && height > 0)) {
                const frame: { format: { width: number; height: number } } = await this.call(this.client.getScreenshot, { format: "RGB888", width: 64, height: 64 });
                throw new Error(`the emulator did not say its display's size (a frame came ${frame.format.width}×${frame.format.height})`);
            }
            this.displaySize = { width, height };
        }
        return this.displaySize;
    }

    async rgb(width: number, height: number): Promise<RgbFrame> {
        const image: { format: { width: number; height: number }; image: Buffer } = await this.call(this.client.getScreenshot, {
            format: "RGB888",
            width: Math.round(width),
            height: Math.round(height),
        });
        return { width: image.format.width, height: image.format.height, data: image.image };
    }

    async png(): Promise<Buffer> {
        const image: { image: Buffer } = await this.call(this.client.getScreenshot, { format: "PNG" }, 20_000);
        return image.image;
    }

    async touch(points: TouchPoint[]): Promise<void> {
        await this.call(this.client.sendTouch, {
            touches: points.map((p: TouchPoint): Record<string, unknown> => ({
                identifier: p.id,
                x: Math.round(p.x),
                y: Math.round(p.y),
                pressure: p.down ? 1 : 0,
                ...(p.down ? { expiration: "NEVER_EXPIRE" } : {}),
            })),
        });
    }

    async key(key: string, type: "keydown" | "keyup" | "keypress"): Promise<void> {
        await this.call(this.client.sendKey, { key, eventType: type });
    }

    close(): void {
        this.client.close();
    }
}
