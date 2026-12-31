/**
 * The emulator games are played on: an AVD of its own (`ibgamer-game`), made here from a system image the SDK
 * has — the SDK's avdmanager is often not installed. Small (720×1280, 1.5 GB) so a frame is cheap to read and
 * a game boots fast, and a Google APIs image without the Play Store when there is one: such an image lets
 * `adb root` in, which stopping a game's process between steps needs (and Frida later).
 */

import { existsSync, mkdirSync, readdirSync, writeFileSync } from "fs";
import { arch, homedir } from "os";
import { join } from "path";
import { AndroidSdk } from "./sdk";

export const GAME_AVD: string = "ibgamer-game";

export interface SystemImage {
    /** Relative to the SDK root, with a trailing separator: `system-images/android-37.0/google_apis/arm64-v8a/`. */
    dir: string;
    /** The platform's directory name: `android-37.0`. */
    target: string;
    /** `google_apis`, `google_apis_playstore`, `default`… (a suffix such as `_ps16k` kept). */
    tag: string;
    abi: string;
}

export interface AvdOptions {
    width: number;
    height: number;
    density: number;
    ramMb: number;
}

export const GAME_AVD_OPTIONS: AvdOptions = { width: 720, height: 1280, density: 320, ramMb: 1536 };

/** Where AVDs live: ANDROID_AVD_HOME, else `<ANDROID_EMULATOR_HOME or ~/.android>/avd`. */
export function avdHome(env: NodeJS.ProcessEnv = process.env): string {
    return env.ANDROID_AVD_HOME || join(env.ANDROID_EMULATOR_HOME || join(homedir(), ".android"), "avd");
}

/** The system images the SDK holds. */
export function systemImages(sdk: AndroidSdk): SystemImage[] {
    const base: string = join(sdk.root, "system-images");
    const list: (dir: string) => string[] = (dir: string): string[] => {
        try {
            return readdirSync(dir, { withFileTypes: true }).filter((e: { isDirectory(): boolean; name: string }): boolean => e.isDirectory() && !e.name.startsWith(".")).map((e: { name: string }): string => e.name);
        } catch {
            return [];
        }
    };
    const out: SystemImage[] = [];
    for (const target of list(base)) {
        for (const tag of list(join(base, target))) {
            for (const abi of list(join(base, target, tag))) {
                out.push({ dir: `system-images/${target}/${tag}/${abi}/`, target, tag, abi });
            }
        }
    }
    return out;
}

/** The ABI this machine runs natively. */
export function hostAbi(cpu: string = arch()): string {
    return cpu === "arm64" ? "arm64-v8a" : "x86_64";
}

function apiLevel(target: string): number {
    const m: RegExpExecArray | null = /android-(\d+(?:\.\d+)?)/.exec(target);
    return m ? Number(m[1]) : 0;
}

/**
 * The image to make the game AVD from: the host's ABI only (another runs emulated, far too slow to play on); a Google
 * APIs image without the Play Store first (rootable), then any rootable one, then a Play Store one; the newest API.
 */
export function pickImage(images: SystemImage[], abi: string = hostAbi()): SystemImage | undefined {
    const rank: (image: SystemImage) => number = (image: SystemImage): number =>
        image.tag.includes("playstore") ? 2 : image.tag.startsWith("google_apis") ? 0 : 1;
    return images
        .filter((image: SystemImage): boolean => image.abi === abi)
        .sort((a: SystemImage, b: SystemImage): number => rank(a) - rank(b) || apiLevel(b.target) - apiLevel(a.target))[0];
}

/** The AVD's config.ini. */
export function avdConfig(name: string, image: SystemImage, options: AvdOptions): string {
    const playStore: boolean = image.tag.includes("playstore");
    const lines: Array<[string, string | number]> = [
        ["AvdId", name],
        ["avd.ini.displayname", name],
        ["avd.ini.encoding", "UTF-8"],
        ["PlayStore.enabled", playStore ? "true" : "false"],
        ["abi.type", image.abi],
        ["hw.cpu.arch", image.abi.startsWith("arm64") ? "arm64" : image.abi.startsWith("x86_64") ? "x86_64" : image.abi],
        ["hw.cpu.ncore", 4],
        ["hw.ramSize", options.ramMb],
        ["vm.heapSize", 256],
        ["disk.dataPartition.size", "4G"],
        ["hw.lcd.width", options.width],
        ["hw.lcd.height", options.height],
        ["hw.lcd.density", options.density],
        ["hw.initialOrientation", "portrait"],
        ["hw.keyboard", "yes"],
        ["hw.mainKeys", "no"],
        ["hw.gpu.enabled", "yes"],
        ["hw.gpu.mode", "auto"],
        ["hw.audioInput", "no"],
        ["hw.audioOutput", "no"],
        ["hw.camera.back", "none"],
        ["hw.camera.front", "none"],
        ["hw.gps", "no"],
        ["hw.sdCard", "no"],
        ["showDeviceFrame", "no"],
        ["fastboot.forceColdBoot", "yes"],
        ["image.sysdir.1", image.dir],
        ["tag.id", image.tag.replace(/_ps16k$/, "")],
        ["target", image.target],
    ];
    return lines.map(([key, value]: [string, string | number]): string => `${key}=${value}`).join("\n") + "\n";
}

/** The AVD's own `<name>.ini` beside its folder. */
export function avdIni(name: string, home: string, image: SystemImage): string {
    return `avd.ini.encoding=UTF-8\npath=${join(home, `${name}.avd`)}\npath.rel=avd/${name}.avd\ntarget=${image.target}\n`;
}

export interface MadeAvd {
    name: string;
    path: string;
    image: SystemImage;
    /** False: it was there already, left as it is. */
    created: boolean;
}

/** Makes the game AVD when there is none (an existing one is left as it is). */
export function ensureGameAvd(sdk: AndroidSdk, options: { name?: string; home?: string; avd?: AvdOptions } = {}): MadeAvd {
    const name: string = options.name ?? GAME_AVD;
    const home: string = options.home ?? avdHome();
    const path: string = join(home, `${name}.avd`);
    const image: SystemImage | undefined = pickImage(systemImages(sdk));
    if (!image) {
        throw new Error(
            `no ${hostAbi()} system image in ${join(sdk.root, "system-images")}: install one with Android Studio's SDK Manager ` +
                `(a "Google APIs" image, not "Google Play": its games' clock is held through Frida, which needs adb as root)`
        );
    }
    if (existsSync(join(home, `${name}.ini`)) && existsSync(join(path, "config.ini"))) {
        return { name, path, image, created: false };
    }
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "config.ini"), avdConfig(name, image, options.avd ?? GAME_AVD_OPTIONS));
    writeFileSync(join(home, `${name}.ini`), avdIni(name, home, image));
    return { name, path, image, created: true };
}
