/**
 * The Android backend on a real emulator, with the test game (tests/fixtures/android/hopper): run only with
 * IBGAMER_ANDROID_E2E=1, the APK built (node scripts/build-test-apk.js) and the SDK there. Uses a running game emulator
 * (ibgamer device start), else boots one. The game's own time and state come from its log (HOPPER lines).
 */

import { execFileSync } from "child_process";
import { existsSync } from "fs";
import path from "path";
import { AndroidGame } from "../../src/device/android-game";
import { DeviceHost } from "../../src/device/host";
import { requireSdk } from "../../src/device/sdk";
import { StepResult } from "../../src/devtools/protocol";

const APK: string = path.join(__dirname, "..", "fixtures", "android", "build", "hopper.apk");
const run: boolean = process.env.IBGAMER_ANDROID_E2E === "1" && existsSync(APK);
const maybe: jest.Describe = run ? describe : describe.skip;

maybe("AndroidGame on the emulator (Hopper)", (): void => {
    jest.setTimeout(300_000);
    const host: DeviceHost = new DeviceHost();
    let serial: string = "";

    /** The game's own time (ms) and state, from its last log line. */
    function hopper(): { t: number; before: number; over: boolean } {
        const adb: string = requireSdk().adb;
        const line: string = execFileSync(adb, ["-s", serial, "logcat", "-d", "-t", "3", "-s", "HOPPER:I"], { encoding: "utf8" })
            .split("\n")
            .filter((l: string): boolean => l.includes("t="))
            .pop() as string;
        return { t: Number(/t=(\d+)/.exec(line)?.[1]), before: Number(/before=(\d)/.exec(line)?.[1] ?? 0), over: /over=true/.test(line) };
    }

    const game: AndroidGame = new AndroidGame(host, (): string => APK);

    beforeAll(async (): Promise<void> => {
        const lease = await host.acquire();
        serial = lease.emulator.serial;
        lease.release();
    });

    afterAll(async (): Promise<void> => {
        await game.close();
    });

    it("holds the game's time between steps and runs exactly what a step asks", async (): Promise<void> => {
        await game.open({ url: "android-app://ai.ironbee.hopper", adapters: [], android: { game: "hopper", apk: "hopper.apk", activity: ".MainActivity", grid: { width: 48 } }, bootMs: 1_000 });
        await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 300);
        });
        const held: number = hopper().t;
        await new Promise<void>((resolve: () => void): void => {
            setTimeout(resolve, 1_000);
        });
        expect(hopper().t).toBe(held);
        let last: StepResult = {};
        for (let i: number = 0; i < 20; i++) {
            last = await game.step({ advanceMs: 50 });
        }
        // The game simulates in 16 ms steps: 1000 ms of its time is 62 or 63 of them.
        expect(Math.abs(hopper().t - held - 1_000)).toBeLessThanOrEqual(16);
        expect(last.clockMs).toBe(1_000);
        const grid = last.raw as { w: number; h: number; px: string };
        expect([grid.w, grid.h, grid.px.length]).toEqual([48, 85, 48 * 85 * 3]);
        // The player is a green square on the ground: "3d5" cells.
        expect(grid.px).toContain("3d5");
    });

    it("reads Android's views on the way in, and a tap where one is takes it on", async (): Promise<void> => {
        await game.open({ url: "android-app://ai.ironbee.hopper", adapters: [], android: { game: "hopper", activity: ".MenuActivity", look: true }, bootMs: 1_500 });
        const look = (await game.step({ advanceMs: 0 })).raw as { text: string; clickables: Array<{ text: string; at: { x: number; y: number } }> };
        expect(look.text).toContain("Welcome to Hopper");
        const play = look.clickables.find((c: { text: string }): boolean => /play/i.test(c.text));
        expect(play).toBeDefined();
        await game.step({ click: play?.at, advanceMs: 500, observe: false });
        expect(hopper().before).toBe(1);
        await game.step({ click: { x: 0.5, y: 0.5 }, advanceMs: 500, observe: false });
        expect(hopper().before).toBe(0);
    });
});
