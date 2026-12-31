/**
 * The emulators games are played on, one game at a time each: a game run takes one (`acquire`) and gives it back when
 * it closes — across processes too (the UI and a training in a terminal): a game holds the emulator's lock file
 * (`<tmp>/ibgamer-device-<serial>.lock`, its process id; one whose process is gone is taken over), and a game of
 * another process waits for it. One by default (`IBGAMER_ANDROID_DEVICES` allows more: each is ~2 GB of memory and a share of the GPU),
 * booted on first use from the game AVD — or, already running, the game AVD booted with a gRPC token (by hand, or by
 * another run of this process) is used as it is and left running.
 */

import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import { Adb, execAdb } from "./adb";
import { ensureGameAvd, GAME_AVD } from "./avd";
import { bootEmulator, DeviceScreen, EmulatorControl, RunningEmulator, runningEmulators, stopEmulator } from "./emulator";
import { AndroidSdk, requireSdk } from "./sdk";

export interface DeviceLease {
    emulator: RunningEmulator;
    adb: Adb;
    screen: DeviceScreen;
    /** adbd runs as root: Frida's server can run, and with it a game's frozen clock. */
    rooted: boolean;
    release(): void;
}

export interface DeviceHostOptions {
    sdk?: AndroidSdk;
    /** The AVD to boot (default the game AVD, made when missing). */
    avd?: string;
    /** How many emulators at once (default 1). */
    max?: number;
    headless?: boolean;
    /** Where the emulators' lock files are (default the system's temporary folder). */
    lockDir?: string;
    /** Tests: what boots, finds and connects to an emulator. */
    boot?: (sdk: AndroidSdk, avd: string, headless: boolean) => Promise<RunningEmulator>;
    running?: () => RunningEmulator[];
    connect?: (sdk: AndroidSdk, emulator: RunningEmulator) => { adb: Adb; screen: DeviceScreen };
}

/** How often a game waiting for an emulator another process plays on looks again. */
const LOCK_POLL_MS: number = 500;

/** The lock file of an emulator's game: which process plays on it. */
export function deviceLockFile(serial: string, dir: string = tmpdir()): string {
    return join(dir, `ibgamer-device-${serial.replace(/[^\w.-]/g, "_")}.lock`);
}

function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (err: unknown) {
        return (err as { code?: string }).code === "EPERM";
    }
}

/** Takes the emulator for this process's game: false while a live process (another) plays on it. */
export function lockDevice(file: string, pid: number = process.pid): boolean {
    for (let attempt: number = 0; attempt < 2; attempt++) {
        try {
            writeFileSync(file, String(pid), { flag: "wx" });
            return true;
        } catch (err: unknown) {
            if ((err as { code?: string }).code !== "EEXIST") {
                throw err;
            }
        }
        let holder: number = NaN;
        try {
            holder = Number(readFileSync(file, "utf8").trim());
        } catch {
            continue;
        }
        if (Number.isInteger(holder) && holder > 0 && processAlive(holder)) {
            return false;
        }
        // Its process is gone (it ended without a word): taken over.
        try {
            unlinkSync(file);
        } catch {
            // Taken over by another first: the next attempt says.
        }
    }
    return false;
}

/** A process waiting for the emulator says so: `<lock>.want-<pid>`, made when it first waits. */
function wantFile(file: string, pid: number): string {
    return `${file}.want-${pid}`;
}

export function wantDevice(file: string, pid: number = process.pid): void {
    const want: string = wantFile(file, pid);
    if (!existsSync(want)) {
        writeFileSync(want, String(Date.now()));
    }
}

export function unwantDevice(file: string, pid: number = process.pid): void {
    try {
        unlinkSync(wantFile(file, pid));
    } catch {
        // Not waiting.
    }
}

/**
 * Whether another live process has waited for the emulator longer than this one (this one not waiting at all counts as
 * the newest): it goes first. A game that ends and the next of the same process would otherwise take the emulator back
 * at once, and a process looking again every 500 ms would wait for good.
 */
export function anotherWaitsFirst(file: string, pid: number = process.pid): boolean {
    const dir: string = dirname(file);
    const prefix: string = `${basename(file)}.want-`;
    const since: (name: string) => number = (name: string): number => {
        try {
            return Number(readFileSync(join(dir, name), "utf8").trim()) || 0;
        } catch {
            return 0;
        }
    };
    let names: string[] = [];
    try {
        names = readdirSync(dir).filter((name: string): boolean => name.startsWith(prefix));
    } catch {
        return false;
    }
    const own: string = `${prefix}${pid}`;
    const mine: number = names.includes(own) ? since(own) : Infinity;
    return names.some((name: string): boolean => {
        const other: number = Number(name.slice(prefix.length));
        if (other === pid || !Number.isInteger(other)) {
            return false;
        }
        if (!processAlive(other)) {
            try {
                unlinkSync(join(dir, name));
            } catch {
                // Gone already.
            }
            return false;
        }
        return since(name) < mine;
    });
}

export function unlockDevice(file: string, pid: number = process.pid): void {
    try {
        if (Number(readFileSync(file, "utf8").trim()) === pid) {
            unlinkSync(file);
        }
    } catch {
        // Gone already.
    }
}

interface Device {
    emulator: RunningEmulator;
    adb: Adb;
    screen: DeviceScreen;
    rooted: boolean;
    busy: boolean;
}

export class DeviceHost {
    private readonly devices: Device[] = [];
    private readonly waiting: Array<() => void> = [];
    private booting: number = 0;
    private sdkFound: AndroidSdk | undefined;

    constructor(private readonly options: DeviceHostOptions = {}) {}

    private get sdk(): AndroidSdk {
        this.sdkFound ??= this.options.sdk ?? requireSdk();
        return this.sdkFound;
    }

    private get max(): number {
        return Math.max(1, Math.floor(this.options.max ?? (Number(process.env.IBGAMER_ANDROID_DEVICES) || 1)));
    }

    /**
     * A device of its own for one game run; waits while every one plays another game, of this process or another
     * (`signal` stops the wait).
     */
    async acquire(signal?: AbortSignal): Promise<DeviceLease> {
        for (;;) {
            if (signal?.aborted) {
                for (const device of this.devices) {
                    unwantDevice(this.lockFile(device));
                }
                signal.throwIfAborted();
            }
            for (const device of this.devices) {
                if (device.busy) {
                    continue;
                }
                const file: string = this.lockFile(device);
                if (!anotherWaitsFirst(file) && lockDevice(file)) {
                    unwantDevice(file);
                    device.busy = true;
                    return this.lease(device);
                }
                // Played on by another process, or waited for longer by one: in the queue.
                wantDevice(file);
            }
            if (this.devices.length + this.booting < this.max) {
                this.booting++;
                let device: Device;
                try {
                    device = await this.start();
                } finally {
                    this.booting--;
                }
                this.devices.push(device);
                continue;
            }
            // Released here (a game of this process closing), or looked at again for one of another process.
            await new Promise<void>((resolve: () => void): void => {
                const timer: NodeJS.Timeout = setTimeout(done, LOCK_POLL_MS);
                function done(): void {
                    clearTimeout(timer);
                    resolve();
                }
                this.waiting.push(done);
                signal?.addEventListener("abort", done, { once: true });
            });
        }
    }

    private lockFile(device: Device): string {
        return deviceLockFile(device.emulator.serial, this.options.lockDir);
    }

    private lease(device: Device): DeviceLease {
        let released: boolean = false;
        return {
            emulator: device.emulator,
            adb: device.adb,
            screen: device.screen,
            rooted: device.rooted,
            release: (): void => {
                if (released) {
                    return;
                }
                released = true;
                device.busy = false;
                unlockDevice(this.lockFile(device));
                this.waiting.splice(0).forEach((wake: () => void): void => wake());
            },
        };
    }

    private async start(): Promise<Device> {
        // IBGAMER_ANDROID_AVD: another emulator for this process's games (two runs side by side, each on its own).
        const avd: string = this.options.avd ?? (process.env.IBGAMER_ANDROID_AVD || GAME_AVD);
        const inUse: Set<string> = new Set(this.devices.map((d: Device): string => d.emulator.serial));
        const found: RunningEmulator | undefined = (this.options.running ?? runningEmulators)().find(
            (e: RunningEmulator): boolean => e.avd === avd && !inUse.has(e.serial)
        );
        let emulator: RunningEmulator;
        if (found) {
            emulator = found;
        } else {
            if (avd === GAME_AVD && !this.options.boot) {
                ensureGameAvd(this.sdk);
            }
            emulator = await (this.options.boot ?? ((sdk: AndroidSdk, name: string, headless: boolean): Promise<RunningEmulator> => bootEmulator(sdk, { avd: name, headless })))(
                this.sdk,
                avd,
                this.options.headless === true
            );
        }
        const connected: { adb: Adb; screen: DeviceScreen } = (
            this.options.connect ??
            ((sdk: AndroidSdk, e: RunningEmulator): { adb: Adb; screen: DeviceScreen } => ({ adb: new Adb(e.serial, execAdb(sdk.adb)), screen: new EmulatorControl(sdk, e) }))
        )(this.sdk, emulator);
        const rooted: boolean = await connected.adb.root().catch((): boolean => false);
        await connected.adb.hideErrorDialogs();
        return { emulator, adb: connected.adb, screen: connected.screen, rooted, busy: false };
    }

    /** The emulators this host booted shut down; those it found running are left so. */
    async shutdown(): Promise<void> {
        const devices: Device[] = this.devices.splice(0);
        for (const device of devices) {
            device.screen.close();
            if (device.emulator.owned) {
                await stopEmulator(this.sdk, device.emulator).catch((): void => undefined);
            }
        }
    }
}
