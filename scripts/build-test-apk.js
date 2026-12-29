/**
 * Builds the Android test game (tests/fixtures/android/hopper) into tests/fixtures/android/build/hopper.apk with the SDK's
 * own tools, no Gradle: aapt2 (the manifest), javac + d8 (the code), zipalign and apksigner (a debug key made here).
 * Needs a JDK (javac, keytool) and the Android SDK (ANDROID_HOME, else ~/Library/Android/sdk) with a platform and
 * build-tools. Used by the Android integration tests (IBGAMER_ANDROID_E2E=1) and the measurements.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..", "tests", "fixtures", "android");
const source = path.join(root, "hopper");
const out = path.join(root, "build");
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(os.homedir(), "Library", "Android", "sdk");

function newest(dir) {
    const names = fs.readdirSync(dir).filter((name) => !name.startsWith("."));
    if (names.length === 0) {
        throw new Error(`nothing in ${dir}`);
    }
    return path.join(dir, names.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop());
}

function run(command, args) {
    execFileSync(command, args, { stdio: ["ignore", "ignore", "inherit"] });
}

function javaFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(dir, entry.name);
        return entry.isDirectory() ? javaFiles(file) : entry.name.endsWith(".java") ? [file] : [];
    });
}

function classFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(dir, entry.name);
        return entry.isDirectory() ? classFiles(file) : entry.name.endsWith(".class") ? [file] : [];
    });
}

const tools = newest(path.join(sdk, "build-tools"));
const androidJar = path.join(newest(path.join(sdk, "platforms")), "android.jar");
// The build's own files go; its debug key stays, so a new build installs over the last one (same signature).
for (const name of ["classes", "dex", "unsigned.apk", "aligned.apk", "hopper.apk", "hopper.apk.idsig"]) {
    fs.rmSync(path.join(out, name), { recursive: true, force: true });
}
fs.mkdirSync(path.join(out, "classes"), { recursive: true });
fs.mkdirSync(path.join(out, "dex"), { recursive: true });

const unsigned = path.join(out, "unsigned.apk");
run(path.join(tools, "aapt2"), ["link", "-o", unsigned, "--manifest", path.join(source, "AndroidManifest.xml"), "-I", androidJar]);
run("javac", ["--release", "11", "-classpath", androidJar, "-d", path.join(out, "classes"), ...javaFiles(path.join(source, "src"))]);
run(path.join(tools, "d8"), ["--lib", androidJar, "--min-api", "24", "--output", path.join(out, "dex"), ...classFiles(path.join(out, "classes"))]);
run("zip", ["-q", "-j", unsigned, path.join(out, "dex", "classes.dex")]);
const aligned = path.join(out, "aligned.apk");
run(path.join(tools, "zipalign"), ["-f", "4", unsigned, aligned]);
const keystore = path.join(out, "debug.keystore");
if (!fs.existsSync(keystore)) run("keytool", ["-genkeypair", "-keystore", keystore, "-storepass", "android", "-keypass", "android", "-alias", "debug",
    "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=ibgamer test"]);
const apk = path.join(out, "hopper.apk");
run(path.join(tools, "apksigner"), ["sign", "--ks", keystore, "--ks-pass", "pass:android", "--out", apk, aligned]);
console.log(apk);
