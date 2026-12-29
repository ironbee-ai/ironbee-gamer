import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Adb, AdbRunner } from "../../../src/device/adb";
import { AndroidGame } from "../../../src/device/android-game";
import { DeviceScreen, RgbFrame, RunningEmulator, TouchPoint } from "../../../src/device/emulator";
import { anotherWaitsFirst, deviceLockFile, DeviceHost, lockDevice, unlockDevice, unwantDevice, wantDevice } from "../../../src/device/host";
import { AndroidSdk } from "../../../src/device/sdk";
import { OpenRequest, StepResult } from "../../../src/devtools/protocol";

const clock = {
    hold: jest.fn(async (): Promise<void> => undefined),
    advance: jest.fn(async (): Promise<void> => undefined),
    release: jest.fn(async (): Promise<void> => undefined),
    detach: jest.fn(async (): Promise<void> => undefined),
    vsyncs: ["libandroid_runtime.so"],
};
const spawnWithClock = jest.fn(async (): Promise<{ pid: number; clock: typeof clock }> => ({ pid: 4242, clock }));
const ensureFridaServer = jest.fn(async (): Promise<void> => undefined);

jest.mock("../../../src/device/frida", () => ({
    spawnWithClock: (...args: unknown[]): unknown => (spawnWithClock as (...a: unknown[]) => unknown)(...args),
    ensureFridaServer: (...args: unknown[]): unknown => (ensureFridaServer as (...a: unknown[]) => unknown)(...args),
}));

const SDK: AndroidSdk = { root: "/sdk", adb: "adb", emulator: "emulator", proto: "p", protoDir: "d" };
const EMULATOR: RunningEmulator = { pid: 1, serial: "emulator-5554", grpcPort: 9000, token: "t", avd: "ibgamer-game", owned: false };

/** A device that records what is done to it: adb's commands, touches and keys. */
class FakeDevice {
    commands: string[] = [];
    touches: TouchPoint[][] = [];
    keys: string[] = [];
    installed: boolean = true;
    root: boolean = true;

    runner: AdbRunner = async (args: string[]): Promise<string> => {
        const command: string = args.slice(2).join(" ");
        this.commands.push(command);
        if (command.startsWith("shell pm path")) {
            return this.installed ? "package:/data/app/base.apk" : "";
        }
        if (command === "install -r -g /lib/hopper/hopper.apk") {
            this.installed = true;
            return "Success";
        }
        if (command === "shell id -u") {
            return this.root ? "0" : "2000";
        }
        if (command.startsWith("shell pidof")) {
            return "4242";
        }
        if (command === "shell date +%s.%3N") {
            return "100.000";
        }
        if (command.startsWith("shell logcat -d -v epoch -s ActivityTaskManager:I")) {
            return "  100.500  1000  1000 I ActivityTaskManager: Displayed ai.ironbee.hopper/.MainActivity for user 0: +480ms";
        }
        return "";
    };

    screen: DeviceScreen = {
        size: async (): Promise<{ width: number; height: number }> => ({ width: 720, height: 1280 }),
        rgb: async (width: number, height: number): Promise<RgbFrame> => ({ width, height, data: Buffer.alloc(width * height * 3, 0x11) }),
        png: async (): Promise<Buffer> => Buffer.from("png"),
        touch: async (points: TouchPoint[]): Promise<void> => {
            this.touches.push(points);
        },
        key: async (key: string, type: string): Promise<void> => {
            this.keys.push(`${type} ${key}`);
        },
        close: (): void => undefined,
    };
}

/** Each host its own lock folder (removed after the tests): a game a test leaves open would hold the lock for the next test. */
const lockDirs: string[] = [];
function newLockDir(): string {
    const dir: string = mkdtempSync(join(tmpdir(), "ibgamer-locks-"));
    lockDirs.push(dir);
    return dir;
}
afterAll((): void => {
    for (const dir of lockDirs) {
        rmSync(dir, { recursive: true, force: true });
    }
});

function hostFor(device: FakeDevice, max: number = 1, lockDir: string = newLockDir()): DeviceHost {
    return new DeviceHost({
        sdk: SDK,
        max,
        lockDir,
        running: (): RunningEmulator[] => [EMULATOR],
        connect: (): { adb: Adb; screen: DeviceScreen } => ({ adb: new Adb(EMULATOR.serial, device.runner), screen: device.screen }),
    });
}

const OPEN: OpenRequest = {
    url: "android-app://ai.ironbee.hopper",
    adapters: [],
    android: { game: "hopper", apk: "hopper.apk", activity: ".MainActivity", grid: { width: 8 } },
    bootMs: 0,
};

describe("AndroidGame", (): void => {
    beforeEach((): void => {
        jest.clearAllMocks();
    });

    it("installs the game's APK when the emulator lacks the app, and has Frida start it fresh, its clock held from its first frame", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        device.installed = false;
        const game: AndroidGame = new AndroidGame(hostFor(device), (id: string, apk: string): string => `/lib/${id}/${apk}`);
        await expect(game.open(OPEN)).resolves.toEqual({ url: OPEN.url, title: "ai.ironbee.hopper" });
        expect(device.commands).toContain("install -r -g /lib/hopper/hopper.apk");
        expect(device.commands).toContain(
            "shell am force-stop ai.ironbee.hopper; pm clear ai.ironbee.hopper >/dev/null; am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1; true"
        );
        expect(device.commands).toContain("shell settings put global hide_error_dialogs 1; settings put secure immersive_mode_confirmations confirmed");
        // Started by Frida (spawned suspended, the clock held, let go), not by the launcher; the boot run on the held clock.
        expect(device.commands.some((c: string): boolean => c.includes("am start"))).toBe(false);
        expect(ensureFridaServer).toHaveBeenCalled();
        expect(spawnWithClock).toHaveBeenCalledWith("emulator-5554", "ai.ironbee.hopper", ".MainActivity");
        expect(clock.advance).toHaveBeenCalledWith(0);
    });

    it("says which file is missing when the app is not installed and its APK is not there", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        device.installed = false;
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await expect(game.open(OPEN)).rejects.toThrow(/its APK \(hopper\.apk\) is not in the game's folder/);
    });

    it("runs a step's game time on the held clock and reads the screen as the colour grid", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await game.open(OPEN);
        const first: StepResult = await game.step({ advanceMs: 40 });
        expect(clock.advance).toHaveBeenCalledWith(40);
        expect(first.clockMs).toBe(40);
        expect(first.raw).toMatchObject({ w: 8, h: 14, box: { x: 0, y: 0, width: 720, height: 1280 } });
        expect((first.raw as { px: string }).px).toBe("111".repeat(8 * 14));
        expect((await game.step({ advanceMs: 10, observe: false })).clockMs).toBe(50);
    });

    it("taps for a click, holds a finger for the pointer, and holds and presses keys", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await game.open(OPEN);
        await game.step({ click: { x: 0.5, y: 0.25 }, hold: ["ArrowLeft"], press: ["Enter"], observe: false });
        expect(device.touches).toEqual([[{ id: 1, x: 359.5, y: 319.75, down: true }], [{ id: 1, x: 359.5, y: 319.75, down: false }]]);
        expect(device.keys).toEqual(["keydown ArrowLeft", "keypress Enter"]);
        await game.step({ pointer: true, hold: [], observe: false });
        expect(device.touches[2]).toEqual([{ id: 0, x: 359.5, y: 639.5, down: true }]);
        expect(device.keys[2]).toBe("keyup ArrowLeft");
        await game.step({ pointer: false, observe: false });
        expect(device.touches[3]).toEqual([{ id: 0, x: 359.5, y: 639.5, down: false }]);
    });

    it("draws a swipe a frame at a time on the held clock, then lifts it; several paths move as many fingers at once", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await game.open(OPEN);
        clock.advance.mockClear();
        const result: StepResult = await game.step({ swipe: { from: { x: 0.5, y: 0.75 }, to: { x: 0.5, y: 0.25 }, ms: 64 }, advanceMs: 100, observe: false });
        // 64 ms in 4 frames of 16: 5 positions down, then up at the end; then the rest of the step's 100 ms.
        expect(device.touches.map((t: TouchPoint[]): string => `${t[0].id}:${Math.round(t[0].y)}:${t[0].down ? "d" : "u"}`)).toEqual([
            "6:959:d",
            "6:799:d",
            "6:640:d",
            "6:480:d",
            "6:320:d",
            "6:320:u",
        ]);
        expect(clock.advance.mock.calls.map((c: unknown[]): unknown => c[0])).toEqual([16, 16, 16, 16, 36]);
        expect(result.clockMs).toBe(100);
        device.touches = [];
        await game.step({ swipe: [{ from: { x: 0.4, y: 0.5 }, to: { x: 0.1, y: 0.5 } }, { from: { x: 0.6, y: 0.5 }, to: { x: 0.9, y: 0.5 } }], observe: false });
        expect(device.touches[0].map((t: TouchPoint): number => t.id)).toEqual([6, 7]);
        expect(device.touches[device.touches.length - 1].every((t: TouchPoint): boolean => !t.down)).toBe(true);
        await game.close();
    });

    it("holds several fingers for a pointer of several points: one moved where named again, one no longer named lifted", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await game.open(OPEN);
        await game.step({ pointer: [{ x: 0.25, y: 0.5 }, { x: 0.75, y: 0.5 }], observe: false });
        expect(device.touches[0]).toEqual([
            { id: 0, x: 179.75, y: 639.5, down: true },
            { id: 2, x: 539.25, y: 639.5, down: true },
        ]);
        await game.step({ pointer: { x: 0.5, y: 0.5 }, observe: false });
        expect(device.touches[1]).toEqual([
            { id: 0, x: 359.5, y: 639.5, down: true },
            { id: 2, x: 539.25, y: 639.5, down: false },
        ]);
        await game.step({ pointer: false, observe: false });
        expect(device.touches[2]).toEqual([{ id: 0, x: 359.5, y: 639.5, down: false }]);
        await game.close();
    });

    it("reads its score expression over the raw input, with a memory that lasts the game", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await game.open({ ...OPEN, score: "(memory.n = (memory.n || 0) + 1, { score: raw.w * 10 + memory.n, over: memory.n > 1 })" });
        expect((await game.step({ advanceMs: 10 })).score).toEqual({ score: 81, over: false });
        expect((await game.step({ advanceMs: 10 })).score).toEqual({ score: 82, over: true });
        await game.open({ ...OPEN, score: "raw.nothing.here" });
        expect((await game.step({ advanceMs: 10 })).scoreError).toMatch(/Cannot read properties of undefined/);
        await game.close();
    });

    it("says the game is gone when its process went (Frida's own words name no reason)", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await game.open(OPEN);
        clock.advance.mockRejectedValueOnce(new Error("Script is destroyed"));
        await expect(game.step({ advanceMs: 10 })).rejects.toThrow(/ai\.ironbee\.hopper is gone: it crashed, or Android stopped it as not responding/);
        await game.close();
    });

    it("refuses what acts on a page, and a read expression", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const game: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await expect(game.open({ ...OPEN, read: "window.x" })).rejects.toThrow(/pixel perception/);
        await game.open(OPEN);
        await expect(game.step({ clickOn: "#play" })).rejects.toThrow(/clickOn acts on a page/);
    });

    it("plays live without the frozen clock; paused, it needs adb as root", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const live: AndroidGame = new AndroidGame(hostFor(device), (): undefined => undefined);
        await live.open({ ...OPEN, freezeClock: false });
        expect(spawnWithClock).not.toHaveBeenCalled();
        expect(device.commands).toContain("shell am start -W -n ai.ironbee.hopper/.MainActivity");
        expect((await live.step({ advanceMs: 0 })).raw).toBeDefined();
        await live.close();
        const unrooted: FakeDevice = new FakeDevice();
        unrooted.root = false;
        await expect(new AndroidGame(hostFor(unrooted), (): undefined => undefined).open(OPEN)).rejects.toThrow(/root/);
    });

    it("hands the device back when it closes: the clock let go, the app stopped, the next game takes the device", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const host: DeviceHost = hostFor(device);
        const first: AndroidGame = new AndroidGame(host, (): undefined => undefined);
        await first.open(OPEN);
        const second: AndroidGame = new AndroidGame(host, (): undefined => undefined);
        let opened: boolean = false;
        const secondOpen: Promise<void> = second.open(OPEN).then((): void => {
            opened = true;
        });
        await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 20);
        });
        expect(opened).toBe(false);
        await first.close();
        await secondOpen;
        expect(opened).toBe(true);
        expect(clock.detach).toHaveBeenCalled();
        expect(device.commands).toContain("shell am force-stop ai.ironbee.hopper");
        await second.close();
    });
});

describe("an emulator's lock (one game on it at a time, across processes)", (): void => {
    it("is taken when free, refused while another live process holds it, taken over from one that is gone", (): void => {
        const file: string = deviceLockFile("emulator-5554", newLockDir());
        expect(lockDevice(file, 111)).toBe(true);
        expect(readFileSync(file, "utf8")).toBe("111");
        // process.pid is alive: another game of it, from this host's point of view another process.
        writeFileSync(file, String(process.pid));
        expect(lockDevice(file, 222)).toBe(false);
        // A pid no process has: taken over.
        writeFileSync(file, "999999999");
        expect(lockDevice(file, 333)).toBe(true);
        unlockDevice(file, 444);
        expect(readFileSync(file, "utf8")).toBe("333");
        unlockDevice(file, 333);
        expect(lockDevice(file, 555)).toBe(true);
    });

    it("lets the process that waited longest go first, and forgets one that is gone", (): void => {
        const file: string = deviceLockFile("emulator-5554", newLockDir());
        expect(anotherWaitsFirst(file, process.pid)).toBe(false);
        // The parent process (alive) waits: this one, not waiting, goes after it.
        writeFileSync(`${file}.want-${process.ppid}`, "1000");
        expect(anotherWaitsFirst(file, process.pid)).toBe(true);
        // This one waited first: it goes first.
        writeFileSync(`${file}.want-${process.pid}`, "500");
        expect(anotherWaitsFirst(file, process.pid)).toBe(false);
        unwantDevice(file, process.pid);
        wantDevice(file, process.pid);
        expect(anotherWaitsFirst(file, process.pid)).toBe(true);
        // A waiter whose process is gone is no one.
        unwantDevice(file, process.pid);
        writeFileSync(`${file}.want-${process.ppid}`, "1000");
        writeFileSync(`${file}.want-999999999`, "1");
        unlinkSync(`${file}.want-${process.ppid}`);
        expect(anotherWaitsFirst(file, process.pid)).toBe(false);
        expect(existsSync(`${file}.want-999999999`)).toBe(false);
    });

    it("makes a game of this process wait while another process's game plays on the emulator", async (): Promise<void> => {
        const device: FakeDevice = new FakeDevice();
        const locks: string = newLockDir();
        const file: string = deviceLockFile(EMULATOR.serial, locks);
        writeFileSync(file, String(process.ppid));
        const game: AndroidGame = new AndroidGame(hostFor(device, 1, locks), (): undefined => undefined);
        let opened: boolean = false;
        const open: Promise<void> = game.open(OPEN).then((): void => {
            opened = true;
        });
        await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 100);
        });
        expect(opened).toBe(false);
        unlockDevice(file, process.ppid);
        await open;
        expect(readFileSync(file, "utf8")).toBe(String(process.pid));
        await game.close();
    });
});
