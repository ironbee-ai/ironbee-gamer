import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { avdConfig, ensureGameAvd, GAME_AVD_OPTIONS, hostAbi, pickImage, SystemImage, systemImages } from "../../../src/device/avd";
import { AndroidSdk } from "../../../src/device/sdk";

function image(target: string, tag: string, abi: string = "arm64-v8a"): SystemImage {
    return { dir: `system-images/${target}/${tag}/${abi}/`, target, tag, abi };
}

describe("the game AVD", (): void => {
    let root: string;

    beforeEach((): void => {
        root = mkdtempSync(join(tmpdir(), "ibgamer-avd-"));
    });

    afterEach((): void => {
        rmSync(root, { recursive: true, force: true });
    });

    function sdkWith(images: SystemImage[]): AndroidSdk {
        for (const i of images) {
            mkdirSync(join(root, i.dir), { recursive: true });
        }
        return { root, adb: "adb", emulator: "emulator", proto: "p", protoDir: "d" };
    }

    it("runs natively: arm64 on an arm64 machine, x86_64 elsewhere", (): void => {
        expect(hostAbi("arm64")).toBe("arm64-v8a");
        expect(hostAbi("x64")).toBe("x86_64");
    });

    it("is made from a rootable Google APIs image of the host's ABI, the newest first; the Play Store last", (): void => {
        const images: SystemImage[] = [
            image("android-37.0", "google_apis_playstore"),
            image("android-35", "google_apis"),
            image("android-36.1", "google_apis_ps16k"),
            image("android-37.0", "default"),
            image("android-37.0", "google_apis", "x86_64"),
        ];
        expect(pickImage(images, "arm64-v8a")).toEqual(image("android-36.1", "google_apis_ps16k"));
        expect(pickImage([image("android-37.0", "google_apis_playstore"), image("android-30", "default")], "arm64-v8a")?.tag).toBe("default");
        expect(pickImage([image("android-37.0", "google_apis_playstore")], "arm64-v8a")?.tag).toBe("google_apis_playstore");
        expect(pickImage(images, "armeabi-v7a")).toBeUndefined();
    });

    it("finds the images an SDK holds", (): void => {
        const sdk: AndroidSdk = sdkWith([image("android-37.0", "google_apis"), image("android-35", "default", "x86_64")]);
        expect(systemImages(sdk).map((i: SystemImage) => i.dir).sort()).toEqual(["system-images/android-35/default/x86_64/", "system-images/android-37.0/google_apis/arm64-v8a/"]);
    });

    it("is small and cold-booted, its Play Store off unless its image has one", (): void => {
        const config: string = avdConfig("ibgamer-game", image("android-37.0", "google_apis_ps16k"), GAME_AVD_OPTIONS);
        for (const line of ["hw.lcd.width=720", "hw.lcd.height=1280", "hw.ramSize=1536", "PlayStore.enabled=false", "fastboot.forceColdBoot=yes", "tag.id=google_apis", "image.sysdir.1=system-images/android-37.0/google_apis_ps16k/arm64-v8a/", "target=android-37.0", "hw.cpu.arch=arm64"]) {
            expect(config.split("\n")).toContain(line);
        }
        expect(avdConfig("x", image("android-37.0", "google_apis_playstore"), GAME_AVD_OPTIONS)).toContain("PlayStore.enabled=true");
    });

    it("is made once: an AVD already there is left as it is", (): void => {
        const sdk: AndroidSdk = sdkWith([image("android-37.0", "google_apis", hostAbi())]);
        const home: string = join(root, "avd");
        mkdirSync(home);
        const made = ensureGameAvd(sdk, { home });
        expect(made.created).toBe(true);
        expect(readFileSync(join(home, "ibgamer-game.ini"), "utf8")).toContain(`path=${join(home, "ibgamer-game.avd")}`);
        expect(readFileSync(join(made.path, "config.ini"), "utf8")).toContain("AvdId=ibgamer-game");
        expect(ensureGameAvd(sdk, { home }).created).toBe(false);
    });

    it("says what to install when the SDK has no image this machine runs", (): void => {
        const sdk: AndroidSdk = sdkWith([image("android-37.0", "google_apis", hostAbi() === "x86_64" ? "arm64-v8a" : "x86_64")]);
        expect((): unknown => ensureGameAvd(sdk, { home: root })).toThrow(/no .* system image .*Google APIs/);
    });
});
