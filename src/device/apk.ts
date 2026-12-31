/**
 * What an APK says of itself (the SDK's aapt2, `dump badging`): its package — the game's address, android-app://<package>
 * —, the activity the launcher starts, its name and the native code it carries (an app built for another ABI does not run
 * on the game emulator).
 */

import { execFile } from "child_process";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { AndroidSdk } from "./sdk";

export interface ApkInfo {
    package: string;
    /** The launcher's activity, as its full class name. */
    activity?: string;
    label?: string;
    /** The ABIs of its native code; none: no native code (it runs anywhere). */
    abis: string[];
    /** Built with Unity's IL2CPP (it carries libil2cpp.so): its own objects can be read (the unity reader). */
    unity?: boolean;
}

/** Whether an APK carries Unity's IL2CPP runtime: its zip names lib/<abi>/libil2cpp.so (names are plain text in a zip). */
export function isIl2cpp(apk: string): boolean {
    try {
        return readFileSync(apk).includes("/libil2cpp.so");
    } catch {
        return false;
    }
}

/** `aapt2 dump badging`'s lines, read. */
export function parseBadging(text: string): ApkInfo {
    const pkg: RegExpExecArray | null = /^package: name='([^']+)'/m.exec(text);
    if (!pkg) {
        throw new Error("the APK names no package (is it an APK?)");
    }
    const activity: RegExpExecArray | null = /^launchable-activity: name='([^']+)'/m.exec(text);
    const label: RegExpExecArray | null = /^application-label:'([^']*)'/m.exec(text) ?? /^application: label='([^']*)'/m.exec(text);
    const native: RegExpExecArray | null = /^native-code: (.*)$/m.exec(text);
    return {
        package: pkg[1],
        ...(activity ? { activity: activity[1] } : {}),
        ...(label && label[1] ? { label: label[1] } : {}),
        abis: native ? [...native[1].matchAll(/'([^']+)'/g)].map((m: RegExpMatchArray): string => m[1]) : [],
    };
}

/** The newest build-tools' aapt2. */
export function aapt2Path(sdk: AndroidSdk): string {
    const dir: string = join(sdk.root, "build-tools");
    const versions: string[] = existsSync(dir) ? readdirSync(dir).filter((name: string): boolean => !name.startsWith(".")) : [];
    for (const version of versions.sort((a: string, b: string): number => b.localeCompare(a, undefined, { numeric: true }))) {
        const tool: string = join(dir, version, process.platform === "win32" ? "aapt2.exe" : "aapt2");
        if (existsSync(tool)) {
            return tool;
        }
    }
    throw new Error(`no aapt2 in ${dir}: install the SDK's build-tools (Android Studio's SDK Manager)`);
}

export function readApk(sdk: AndroidSdk, apk: string): Promise<ApkInfo> {
    return new Promise<ApkInfo>((resolve: (info: ApkInfo) => void, reject: (err: Error) => void): void => {
        execFile(aapt2Path(sdk), ["dump", "badging", apk], { encoding: "utf8", maxBuffer: 16 << 20, timeout: 60_000 }, (err: Error | null, stdout: string, stderr: string): void => {
            if (err && !stdout) {
                reject(new Error(`reading ${apk}: ${(stderr || err.message).trim().split("\n").pop()}`));
                return;
            }
            try {
                resolve({ ...parseBadging(stdout), ...(isIl2cpp(apk) ? { unity: true } : {}) });
            } catch (e: unknown) {
                reject(e instanceof Error ? e : new Error(String(e)));
            }
        });
    });
}

/** Whether an APK's native code runs on an emulator of this ABI. */
export function runsOn(info: ApkInfo, abi: string): boolean {
    return info.abis.length === 0 || info.abis.includes(abi);
}
