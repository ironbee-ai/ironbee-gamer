/**
 * adb for one emulator (its serial): installing and starting the game, and a fresh start for every episode. Every call has a time limit: a device that stopped answering must not
 * hang a play.
 */

import { execFile } from "child_process";

const DEFAULT_TIMEOUT_MS: number = 60_000;

export class AdbError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AdbError";
    }
}

/** What runs adb: the real one, or a test's. */
export type AdbRunner = (args: string[], timeoutMs: number) => Promise<string>;

export function execAdb(adbPath: string): AdbRunner {
    return (args: string[], timeoutMs: number): Promise<string> =>
        new Promise<string>((resolve: (out: string) => void, reject: (err: Error) => void): void => {
            execFile(adbPath, args, { encoding: "utf8", timeout: timeoutMs, maxBuffer: 32 << 20 }, (err: Error | null, stdout: string, stderr: string): void => {
                if (err) {
                    const why: string = (stderr || err.message).trim().split("\n").slice(-3).join(" ");
                    reject(new AdbError(`adb ${args.slice(0, 4).join(" ")}: ${why}`));
                    return;
                }
                resolve(stdout);
            });
        });
}

/** A package name as Android takes it (letters, digits, underscores, dots). */
export const PACKAGE_NAME: RegExp = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
/** An activity, full (`com.example/.Main`) or relative to the package (`.Main`). */
export const ACTIVITY_NAME: RegExp = /^\.?[A-Za-z][A-Za-z0-9_$]*(\.[A-Za-z0-9_$]+)*$/;

export class Adb {
    constructor(
        readonly serial: string,
        private readonly run: AdbRunner
    ) {}

    exec(args: string[], timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<string> {
        return this.run(["-s", this.serial, ...args], timeoutMs);
    }

    shell(command: string, timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<string> {
        return this.exec(["shell", command], timeoutMs);
    }

    async isInstalled(pkg: string): Promise<boolean> {
        checkPackage(pkg);
        const out: string = await this.shell(`pm path ${pkg} 2>/dev/null; true`);
        return out.includes("package:");
    }

    async install(apk: string): Promise<void> {
        const out: string = await this.exec(["install", "-r", "-g", apk], 180_000);
        if (!/Success/.test(out)) {
            throw new AdbError(`adb install ${apk}: ${out.trim().split("\n").pop() ?? "failed"}`);
        }
    }

    /** Root for adbd (a Google APIs image allows it): stopping another app's process needs it. Resolves to whether it is. */
    async root(): Promise<boolean> {
        const id: string = await this.shell("id -u").catch((): string => "");
        if (id.trim() === "0") {
            return true;
        }
        await this.exec(["root"], 20_000).catch((): string => "");
        await this.exec(["wait-for-device"], 30_000);
        return (await this.shell("id -u").catch((): string => "")).trim() === "0";
    }

    /** The game from its first frame, as a fresh page load is: its process gone, its data cleared, started again. */
    async freshStart(pkg: string, activity?: string): Promise<void> {
        await this.reset(pkg);
        await this.launch(pkg, activity);
    }

    /** Its process gone, its data cleared, and any system dialog closed: as a clean origin is. */
    async reset(pkg: string): Promise<void> {
        checkPackage(pkg);
        // A system dialog left over (an app "isn't responding", one that "keeps stopping") stays on top of the next game
        // and takes its focus: closed first.
        await this.shell(`am force-stop ${pkg}; pm clear ${pkg} >/dev/null; am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1; true`);
    }

    /** The device's clock (s since the epoch, ms in the fraction): where its log's times are read from. */
    async deviceTime(): Promise<number> {
        return Number((await this.shell("date +%s.%3N")).trim());
    }

    /**
     * Waits until the app's activity has drawn its first frame since `since` (the device's time): Android logs
     * "Displayed <package>/…" then. Resolves to whether it did within `timeoutMs`.
     */
    async waitDisplayed(pkg: string, since: number, timeoutMs: number = 20_000): Promise<boolean> {
        checkPackage(pkg);
        const until: number = Date.now() + timeoutMs;
        while (Date.now() < until) {
            const log: string = await this.shell("logcat -d -v epoch -s ActivityTaskManager:I; true", 10_000).catch((): string => "");
            for (const line of log.split("\n")) {
                const m: RegExpExecArray | null = /^\s*(\d+\.\d+).*Displayed ([^/\s]+)\//.exec(line);
                if (m && m[2] === pkg && Number(m[1]) >= since) {
                    return true;
                }
            }
            await new Promise<void>((resolve: () => void): void => {
                setTimeout(resolve, 200);
            });
        }
        return false;
    }

    async launch(pkg: string, activity?: string): Promise<void> {
        checkPackage(pkg);
        if (activity !== undefined && !ACTIVITY_NAME.test(activity)) {
            throw new AdbError(`not an activity name: ${activity}`);
        }
        const out: string = activity
            ? await this.shell(`am start -W -n ${pkg}/${activity}`, 120_000)
            : await this.shell(`monkey -p ${pkg} -c android.intent.category.LAUNCHER 1`, 120_000);
        if (/Error|No activities found|does not exist/i.test(out)) {
            throw new AdbError(`starting ${pkg}: ${out.trim().split("\n").filter((l: string): boolean => /Error|No activities|does not exist/i.test(l))[0]}`);
        }
    }

    async stopApp(pkg: string): Promise<void> {
        checkPackage(pkg);
        await this.shell(`am force-stop ${pkg}`);
    }

    /** The game's main process id, or undefined when it is not running. */
    async pid(pkg: string): Promise<number | undefined> {
        checkPackage(pkg);
        const out: string = await this.shell(`pidof ${pkg}; true`);
        const first: string | undefined = out.trim().split(/\s+/)[0];
        return first && /^\d+$/.test(first) ? Number(first) : undefined;
    }

    /** Text typed into what has the focus (printable ASCII). */
    async typeText(text: string): Promise<void> {
        // `input text` takes %s for a space; the rest is quoted for the device's shell.
        const escaped: string = text.replace(/[\\'"`$&|;<>()*?!#~^[\]{}]/g, (c: string): string => `\\${c}`).replace(/ /g, "%s");
        await this.shell(`input text ${escaped}`);
    }

    /** The views on the screen, as uiautomator dumps them (XML); empty when it could not (an animation that never idles). */
    async uiDump(): Promise<string> {
        // Into a file, then read: dumped to /dev/tty it writes nothing on recent Androids.
        const file: string = "/data/local/tmp/ibgamer-ui.xml";
        const out: string = await this.shell(`rm -f ${file}; uiautomator dump ${file} >/dev/null 2>&1; cat ${file} 2>/dev/null; true`, 20_000).catch((): string => "");
        const at: number = out.indexOf("<?xml");
        return at >= 0 ? out.slice(at, out.lastIndexOf(">") + 1) : "";
    }

    /** An Android system key (KEYCODE_<name>: BACK, HOME, MENU…). */
    async keyEvent(name: string): Promise<void> {
        if (!/^[A-Z0-9_]+$/.test(name)) {
            throw new AdbError(`not a key code: ${name}`);
        }
        await this.shell(`input keyevent KEYCODE_${name}`);
    }

    /**
     * Android's error dialogs off (an app not responding, one that crashed): a game's emulator has no one to answer them,
     * and one left on the screen sits over every game after it.
     */
    async hideErrorDialogs(): Promise<void> {
        // And the "Viewing full screen" notice a full-screen game gets on its first start (Stack Tower 3D's did): every
        // start is a first one, its data cleared.
        await this.shell("settings put global hide_error_dialogs 1; settings put secure immersive_mode_confirmations confirmed").catch((): string => "");
    }

    /** The emulator's own screen recording into a .webm on this machine (180 s at most a file), or its stop. */
    async screenRecord(file: string | undefined, options: { size?: string; fps?: number; timeLimitS?: number } = {}): Promise<void> {
        if (file === undefined) {
            await this.exec(["emu", "screenrecord", "stop"], 20_000);
            return;
        }
        await this.exec(
            [
                "emu",
                "screenrecord",
                "start",
                ...(options.size ? ["--size", options.size] : []),
                "--fps",
                String(options.fps ?? 24),
                "--time-limit",
                String(options.timeLimitS ?? 180),
                file,
            ],
            20_000
        );
    }

    async bootCompleted(): Promise<boolean> {
        const out: string = await this.shell("getprop sys.boot_completed", 10_000).catch((): string => "");
        return out.trim() === "1";
    }
}

function checkPackage(pkg: string): void {
    if (!PACKAGE_NAME.test(pkg)) {
        throw new AdbError(`not a package name: ${pkg}`);
    }
}
