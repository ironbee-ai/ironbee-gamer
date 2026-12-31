/**
 * Frida on the emulator, for the frozen clock (clock-agent.ts): its server started on the device (root) at the same
 * version as the `frida` module here — the server DevTools caches (`~/.cache/ironbee-devtools`), downloaded from Frida's
 * releases when it is not there — and the clock agent loaded into a game's process.
 */

import { execFile } from "child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { Adb } from "./adb";
import { CLOCK_AGENT } from "./clock-agent";

/** What this uses of the `frida` module (loaded when a frozen clock is first wanted: a native module of ~80 MB). */
interface FridaScript {
    exports: Record<string, (...args: unknown[]) => Promise<unknown>>;
    message: { connect(handler: (message: { type: string; description?: string }) => void): void };
    load(): Promise<void>;
}
interface FridaSession {
    createScript(source: string): Promise<FridaScript>;
    detach(): Promise<void>;
}
interface FridaDevice {
    attach(pid: number): Promise<FridaSession>;
    spawn(program: string, options?: Record<string, unknown>): Promise<number>;
    resume(pid: number): Promise<void>;
}
interface FridaModule {
    getDevice(id: string, options?: { timeout?: number }): Promise<FridaDevice>;
}

let fridaModule: Promise<FridaModule> | undefined;

function loadFrida(): Promise<FridaModule> {
    // Node's own require (an ES module through it, Node ≥ 22.12): a test runner's module system takes no ES module.
    fridaModule ??= Promise.resolve().then((): FridaModule => {
        // process.getBuiltinModule hands Node's own `module`, not a test runner's stand-in.
        const nodeModule: typeof import("module") = (process as unknown as { getBuiltinModule(id: string): typeof import("module") }).getBuiltinModule("module");
        const m: unknown = nodeModule.createRequire(__filename)("frida");
        return ((m as { default?: FridaModule }).default ?? m) as FridaModule;
    });
    return fridaModule;
}

/** The `frida` module's version: the server must be the same. */
export function fridaVersion(): string {
    const pkg: string = join(dirname(require.resolve("frida")), "..", "..", "package.json");
    return (JSON.parse(readFileSync(pkg, "utf8")) as { version: string }).version;
}

/** The device's ABI as Frida's release names it. */
export function fridaArch(abi: string): string {
    if (abi.startsWith("arm64")) {
        return "arm64";
    }
    if (abi.startsWith("armeabi")) {
        return "arm";
    }
    if (abi === "x86_64" || abi === "x86") {
        return abi;
    }
    throw new Error(`no frida-server for the device's ABI ${abi}`);
}

const CACHE_DIR: string = join(homedir(), ".cache", "ironbee-devtools");

/** The server binary for this version and arch: cached, else downloaded (xz, unpacked with the xz tool). */
export async function fridaServerBinary(version: string, arch: string): Promise<string> {
    const name: string = `frida-server-${version}-android-${arch}`;
    const file: string = join(CACHE_DIR, name);
    if (existsSync(file)) {
        return file;
    }
    mkdirSync(CACHE_DIR, { recursive: true });
    const url: string = `https://github.com/frida/frida/releases/download/${version}/${name}.xz`;
    const response: Response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(300_000) });
    if (!response.ok || !response.body) {
        throw new Error(`downloading ${url}: HTTP ${response.status}`);
    }
    // Downloaded whole before it is named .xz: a download cut short is never unpacked.
    const part: string = `${file}.xz.part`;
    await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(part));
    renameSync(part, `${file}.xz`);
    await new Promise<void>((resolve: () => void, reject: (err: Error) => void): void => {
        execFile("xz", ["-d", "-f", `${file}.xz`], (err: Error | null): void => (err ? reject(new Error(`unpacking ${name}.xz needs the xz tool: ${err.message}`)) : resolve()));
    });
    return file;
}

/** The server running on the device (root), started when it is not. */
export async function ensureFridaServer(adb: Adb): Promise<void> {
    const version: string = fridaVersion();
    const remote: string = `/data/local/tmp/ibgamer-frida-server-${version}`;
    const running: string = await adb.shell(`pidof ibgamer-frida-server-${version}; true`);
    if (running.trim()) {
        return;
    }
    const abi: string = (await adb.shell("getprop ro.product.cpu.abi")).trim();
    const exists: string = await adb.shell(`[ -x ${remote} ] && echo yes; true`);
    if (exists.trim() !== "yes") {
        const binary: string = await fridaServerBinary(version, fridaArch(abi));
        await adb.exec(["push", binary, remote], 120_000);
        await adb.shell(`chmod 755 ${remote}`);
    }
    await adb.shell(`(${remote} -D >/dev/null 2>&1 &); true`);
    for (let i: number = 0; i < 50; i++) {
        if ((await adb.shell(`pidof ibgamer-frida-server-${version}; true`)).trim()) {
            return;
        }
        await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 100);
        });
    }
    throw new Error(`frida-server ${version} did not start on ${adb.serial}`);
}

/** The Unity reader in an IL2CPP game's process (agents/unity.js, bundled with frida-il2cpp-bridge by the build). */
export interface UnityReader {
    /** Its Unity version and how many of the game's own MonoBehaviour classes it reads. */
    info: { unity: string; classes: number };
    /** The game's own objects now: `{ objects: [{ class, name?, active?, pos?, fields }] }`. */
    dump(): Promise<unknown>;
    detach(): Promise<void>;
}

/** The bundled agent's file: beside this module's in dist (dist/device/agents/unity.js). */
export function unityAgentPath(): string {
    return join(__dirname, "agents", "unity.js");
}

/** The Unity reader attached to a game's process, once its IL2CPP runtime is up (`timeoutMs`). */
export async function attachUnity(serial: string, pid: number, timeoutMs: number = 30_000): Promise<UnityReader> {
    const file: string = unityAgentPath();
    if (!existsSync(file)) {
        throw new Error(`the Unity reader is not built (${file}): npm run build`);
    }
    const frida: FridaModule = await loadFrida();
    const device: FridaDevice = await frida.getDevice(serial, { timeout: 10_000 });
    const session: FridaSession = await device.attach(pid);
    const script: FridaScript = await session.createScript(readFileSync(file, "utf8"));
    await script.load();
    const within: <T>(work: Promise<T>, what: string) => Promise<T> = <T>(work: Promise<T>, what: string): Promise<T> =>
        Promise.race([
            work,
            new Promise<T>((_resolve: (v: T) => void, reject: (err: Error) => void): void => {
                setTimeout((): void => reject(new Error(`the Unity reader: ${what} took over ${Math.round(timeoutMs / 1000)} s (is it an IL2CPP game?)`)), timeoutMs).unref();
            }),
        ]);
    let info: { unity: string; classes: number };
    try {
        info = (await within(script.exports.ready(), "finding the game's IL2CPP runtime")) as { unity: string; classes: number };
    } catch (err: unknown) {
        await session.detach().catch((): void => undefined);
        throw err;
    }
    return {
        info,
        dump: (): Promise<unknown> => within(script.exports.dump(), "a reading"),
        detach: (): Promise<void> => session.detach(),
    };
}

/** A game's frozen clock: the agent in its process. */
export interface GameClock {
    /** Time stands where it is. */
    hold(): Promise<void>;
    /** Time runs `ms` on, at the game's own pace from now; resolves at once (the game takes `ms` of real time to play it). */
    advance(ms: number): Promise<void>;
    /** The real clock back. */
    release(): Promise<void>;
    /** Only the thread of this name keeps the virtual time (a Unity game's UnityMain); whether there is one. */
    onlyThread(name: string): Promise<boolean>;
    detach(): Promise<void>;
    /** The vsync hooks found (where the game's frames take their time from). */
    vsyncs: string[];
}

/**
 * The game started by Frida itself, held before any of its code runs: its process spawned suspended, the clock agent
 * loaded and holding its time, then let go — the game's first frame sees the time it started at, however long the app
 * took to come up (started by the launcher and caught after, a game that starts by itself ran ~2.5 s first: Hopper met
 * its first block at the start). `activity`: the one started (default: the launcher's).
 */
export async function spawnWithClock(serial: string, pkg: string, activity?: string): Promise<{ pid: number; clock: GameClock }> {
    const frida: FridaModule = await loadFrida();
    const device: FridaDevice = await frida.getDevice(serial, { timeout: 10_000 });
    const pid: number = await device.spawn(pkg, activity ? { activity: activity.startsWith(".") ? `${pkg}${activity}` : activity } : {});
    try {
        const clock: GameClock = await loadClock(await device.attach(pid));
        await clock.hold();
        await device.resume(pid);
        return { pid, clock };
    } catch (err: unknown) {
        await device.resume(pid).catch((): void => undefined);
        throw err;
    }
}

/** The clock agent attached to a process; its time runs (not held) until `hold`. */
export async function attachClock(serial: string, pid: number): Promise<GameClock> {
    const frida: FridaModule = await loadFrida();
    const device: FridaDevice = await frida.getDevice(serial, { timeout: 10_000 });
    return loadClock(await device.attach(pid));
}

async function loadClock(session: FridaSession): Promise<GameClock> {
    const script: FridaScript = await session.createScript(CLOCK_AGENT);
    let agentError: string | undefined;
    script.message.connect((message: { type: string; description?: string }): void => {
        if (message.type === "error") {
            agentError ??= message.description ?? "the clock agent failed";
        }
    });
    await script.load();
    if (agentError) {
        await session.detach().catch((): void => undefined);
        throw new Error(`the frozen clock could not be put into the game: ${agentError}`);
    }
    // Loaded with the clock running: hold() then release() leaves it as the game had it, and says which vsyncs it took.
    const held: { vsyncs: string[] } = (await script.exports.hold()) as { vsyncs: string[] };
    await script.exports.release();
    return {
        vsyncs: held.vsyncs,
        hold: async (): Promise<void> => {
            await script.exports.hold();
        },
        advance: async (ms: number): Promise<void> => {
            await script.exports.advance(ms);
        },
        release: async (): Promise<void> => {
            await script.exports.release();
        },
        onlyThread: async (name: string): Promise<boolean> => Number(await script.exports.onlyThread(name)) > 0,
        detach: (): Promise<void> => session.detach(),
    };
}
