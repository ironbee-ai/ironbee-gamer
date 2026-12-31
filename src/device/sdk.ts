/**
 * The Android SDK this process drives the emulator with: its adb, its emulator and the emulator's gRPC
 * definition (`emulator_controller.proto`, which the emulator ships). Found from ANDROID_HOME /
 * ANDROID_SDK_ROOT, else where Android Studio puts it.
 */

import { existsSync } from "fs";
import { homedir } from "os";
import { join } from "path";

export interface AndroidSdk {
    root: string;
    adb: string;
    emulator: string;
    /** The emulator's gRPC service definition, and the directory its imports resolve in. */
    proto: string;
    protoDir: string;
}

/** Where Android Studio installs the SDK on this platform. */
function defaultSdkRoot(env: NodeJS.ProcessEnv): string {
    if (process.platform === "darwin") {
        return join(homedir(), "Library", "Android", "sdk");
    }
    if (process.platform === "win32") {
        return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Android", "Sdk");
    }
    return join(homedir(), "Android", "Sdk");
}

/** The SDK's root: the environment's, else Android Studio's default. Not checked. */
export function sdkRoot(env: NodeJS.ProcessEnv = process.env): string {
    return env.ANDROID_HOME || env.ANDROID_SDK_ROOT || defaultSdkRoot(env);
}

/** The SDK with what playing on an emulator needs; undefined, with why, when something is missing. */
export function findSdk(env: NodeJS.ProcessEnv = process.env): { sdk?: AndroidSdk; missing?: string } {
    const root: string = sdkRoot(env);
    const exe: string = process.platform === "win32" ? ".exe" : "";
    const adb: string = join(root, "platform-tools", `adb${exe}`);
    const emulator: string = join(root, "emulator", `emulator${exe}`);
    const protoDir: string = join(root, "emulator", "lib");
    const proto: string = join(protoDir, "emulator_controller.proto");
    for (const [what, path] of [["the Android SDK", root], ["adb (platform-tools)", adb], ["the emulator", emulator], ["the emulator's gRPC definition", proto]] as Array<[string, string]>) {
        if (!existsSync(path)) {
            return { missing: `${what} is not at ${path} (set ANDROID_HOME to the SDK, or install it with Android Studio's SDK Manager)` };
        }
    }
    return { sdk: { root, adb, emulator, proto, protoDir } };
}

/** The SDK, or an error saying what is missing. */
export function requireSdk(env: NodeJS.ProcessEnv = process.env): AndroidSdk {
    const found: { sdk?: AndroidSdk; missing?: string } = findSdk(env);
    if (!found.sdk) {
        throw new Error(found.missing ?? "the Android SDK was not found");
    }
    return found.sdk;
}
