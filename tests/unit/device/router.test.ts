import { GameBrowser } from "../../../src/devtools/client";
import { GameRouter } from "../../../src/device/router";

function fake(name: string, calls: string[]): GameBrowser {
    return {
        open: async () => {
            calls.push(`${name} open`);
            return { url: name, title: name };
        },
        step: async () => {
            calls.push(`${name} step`);
            return {};
        },
        probe: async () => ({ title: name, url: name, canvases: [], calls: {}, engines: [], bodyText: "" }),
        spriteCrops: async () => ({ crops: {} }),
        screenshot: async () => `${name}.png`,
        startRecording: async () => undefined,
        stopRecording: async () => ({}),
        close: async () => {
            calls.push(`${name} close`);
        },
    };
}

describe("GameRouter", (): void => {
    it("plays an android-app:// game on the device and any other in the browser, every later call where it was opened", async (): Promise<void> => {
        const calls: string[] = [];
        let made: number = 0;
        const router: GameRouter = new GameRouter(fake("browser", calls), (): GameBrowser => {
            made++;
            return fake("android", calls);
        });
        await router.open({ url: "android-app://ai.ironbee.hopper", adapters: [] });
        await router.step({});
        expect(await router.screenshot("/d", "x")).toBe("android.png");
        await router.open({ url: "https://example.com/game", adapters: [] });
        await router.step({});
        await router.open({ url: "android-app://ai.ironbee.hopper", adapters: [] });
        await router.close();
        expect(made).toBe(1);
        expect(calls).toEqual(["android open", "android step", "browser open", "browser step", "android open", "browser close", "android close"]);
    });
});
