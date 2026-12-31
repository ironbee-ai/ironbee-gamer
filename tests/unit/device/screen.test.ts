import { inflateSync } from "zlib";
import { parseBadging, runsOn } from "../../../src/device/apk";
import { encodePng } from "../../../src/device/png";
import { screenLook } from "../../../src/device/ui-tree";

describe("encodePng", (): void => {
    it("writes an RGB PNG whose rows are the frame's, each behind filter 0", (): void => {
        const data: Buffer = Buffer.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 1, 2, 3]);
        const png: Buffer = encodePng({ width: 2, height: 2, data });
        expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
        expect([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]]).toEqual([2, 2, 8, 2]);
        const idat: number = png.indexOf("IDAT");
        const length: number = png.readUInt32BE(idat - 4);
        expect(inflateSync(png.subarray(idat + 4, idat + 4 + length))).toEqual(Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 1, 2, 3]));
        expect(png.subarray(png.length - 8, png.length - 4).toString("ascii")).toBe("IEND");
    });
});

describe("screenLook", (): void => {
    const xml: string =
        '<?xml version="1.0"?><hierarchy rotation="0">' +
        '<node index="0" text="" class="android.widget.FrameLayout" clickable="false" focused="false" bounds="[0,0][720,1280]">' +
        '<node index="1" text="Welcome to Hopper" class="android.widget.TextView" clickable="false" bounds="[40,500][680,560]" />' +
        '<node index="2" text="" content-desc="Close &amp; skip" class="android.widget.ImageView" clickable="true" bounds="[650,20][710,80]" />' +
        '<node index="3" text="PLAY" class="android.widget.Button" clickable="true" focused="true" bounds="[520,680][640,754]" />' +
        "</node></hierarchy>";

    it("is the views' text, and where a tap lands on each view that takes one, as fractions of the screen", (): void => {
        expect(screenLook(xml, { width: 720, height: 1280 })).toEqual({
            text: "Welcome to Hopper · Close & skip · PLAY",
            clickables: [
                { text: "Close & skip", kind: "ImageView", at: { x: 0.944, y: 0.039 } },
                { text: "PLAY", kind: "Button", at: { x: 0.806, y: 0.56 } },
            ],
            target: { selector: "the screen", box: { x: 0, y: 0, width: 720, height: 1280 } },
            focused: "PLAY",
        });
    });

    it("is empty when no dump came (an animation that never let uiautomator idle)", (): void => {
        expect(screenLook("", { width: 720, height: 1280 })).toMatchObject({ text: "", clickables: [], focused: null });
    });
});

describe("an APK's badging", (): void => {
    const badging: string = [
        "package: name='com.example.jumper' versionCode='12' versionName='1.2'",
        "application-label:'Jumper'",
        "application: label='Jumper' icon='res/icon.png'",
        "launchable-activity: name='com.example.jumper.UnityPlayerActivity'  label='' icon=''",
        "native-code: 'arm64-v8a' 'armeabi-v7a'",
    ].join("\n");

    it("names the package, the launcher's activity, the app and its native code", (): void => {
        expect(parseBadging(badging)).toEqual({ package: "com.example.jumper", activity: "com.example.jumper.UnityPlayerActivity", label: "Jumper", abis: ["arm64-v8a", "armeabi-v7a"] });
        expect(parseBadging("package: name='a.b'\napplication: label='B'")).toEqual({ package: "a.b", label: "B", abis: [] });
        expect((): unknown => parseBadging("nothing")).toThrow(/no package/);
    });

    it("runs on the emulator when it has no native code or has the emulator's", (): void => {
        expect(runsOn(parseBadging(badging), "arm64-v8a")).toBe(true);
        expect(runsOn(parseBadging(badging), "x86_64")).toBe(false);
        expect(runsOn({ package: "a.b", abis: [] }, "x86_64")).toBe(true);
    });
});
