/** What a page or an APK says about a game to add, and the definition that is saved (src/game/validate.ts checks it). */

import type { Engine } from "@/lib/api";

export interface Box { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }
export interface Input { press?: string[]; click?: true | Point; clickOn?: string; waitMs?: number; advanceMs?: number }
interface Drawn { context?: string | null; selector?: string | null; box?: Box | null }
export interface Probe { title?: string; suggested: string; engines: string[]; canvases: Drawn[]; body?: Box | null; viewport?: { width: number; height: number } }
/** `url`: the address the reader reads the game at, when it opens its state only with an option added to it (`?test`). */
export interface Reader { url?: string; adapter: string; read: string; format: string; score?: string; start?: Input[]; goal?: string; notes?: string; samples: unknown[] }
export interface Apk { upload: string; package: string; activity?: string; label?: string; abis: string[]; runsHere: boolean; abi: string; unity?: boolean }

/** The canvas the game is most likely on: the largest one. */
const canvasOf = (p: Probe): Drawn | null => [...p.canvases].filter((c) => c.box && c.box.width > 0).sort((a, b) => b.box!.width * b.box!.height - a.box!.width * a.box!.height)[0] ?? null;

/** Whether the page can be read as it is drawn, in words. */
export function verdictOf(p: Probe): { ok: boolean; text: string } {
    const drawn: Record<string, string> = {
        phaser: "A Phaser game. Its own objects are read at every step.",
        pixi: "A PixiJS game. The objects it shows are read at every step.",
        cocos: "A Cocos game. Its scene is read at every step.",
        three: "A Three.js game. Its 3D scene and the text over it are read at every step. Its own state is sharper.",
        canvas2d: "Drawn on a 2D canvas. What it draws is read at every step.",
    };
    if (drawn[p.suggested]) {
        return { ok: true, text: drawn[p.suggested] };
    }
    const main: Drawn | null = canvasOf(p);
    const by: string = p.engines.length ? ` by ${p.engines.join(", ")}` : "";
    const webgl: boolean = main ? /webgl/i.test(main.context ?? "") : p.canvases.some((c) => /webgl/i.test(c.context ?? ""));
    if (p.suggested === "pixels") {
        return { ok: true, text: `${webgl ? `Drawn with WebGL${by}` : "Drawn on a canvas that cannot be read directly"}. It can be read by its pixels, which is less exact than its code.` };
    }
    if (webgl) {
        return { ok: false, text: `Drawn with WebGL${by}, which this app does not read directly: only its code can tell where things are.` };
    }
    return { ok: false, text: p.canvases.length ? "Nothing was drawn while the page was looked at. The game may need a click to load." : "No game was found on this page. It may sit in a frame from another site: open the frame's own address instead." };
}

/**
 * What the game's clicks land on, and where it is: its canvas (named only when it is not the page's first), else the body.
 * The page reader checks a start it found by the same rule (clickTargetFor in src/reader/page-reader.ts): keep the two alike.
 */
export function targetOf(p: Probe): { selector: string | null; box: Box } | null {
    const main: Drawn | null = canvasOf(p);
    if (main?.box) {
        return { selector: main === p.canvases[0] ? null : main.selector ?? null, box: main.box };
    }
    return p.body && p.body.width > 0 && p.body.height > 0 ? { selector: "body", box: p.body } : null;
}

export const idOf = (name: string): string => name.toLowerCase().replace(/\.html?$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
export function idOfUrl(url: string): string {
    try {
        const u: URL = new URL(url);
        return idOf(u.pathname.split("/").filter(Boolean).pop() ?? u.hostname.split(".")[0]);
    } catch {
        return "";
    }
}

export interface Draft {
    url: string; name: string; id: string; goal: string; start: "none" | "key" | "click"; key: string; click: Point | null; loading: string;
    scoring: "state" | "expression"; expression: string; label: string; seconds: string; engine: Engine; trainNow: boolean; rounds: string; live: boolean; note: string;
}
export const EMPTY: Draft = { url: "", name: "", id: "", goal: "", start: "none", key: "Space", click: null, loading: "2", scoring: "state", expression: "", label: "points", seconds: "60", engine: "laya", trainNow: true, rounds: "3", live: false, note: "" };

/** The definition saved. `found`: the start the trainer found in the code, kept as it is while no other was chosen. */
export function definitionOf(d: Draft, from: { probe: Probe | null; reader: Reader | null; apk: Apk | null; found: Input[] | null; picture?: string }): Record<string, unknown> {
    const seconds: number = Number(d.seconds) || 60;
    const label: string = d.label.trim() || "points";
    const shared: Record<string, unknown> = { id: d.id.trim(), name: d.name.trim(), goal: d.goal.trim(), budgets: { gameSeconds: seconds, episodes: 1, trainSeconds: seconds }, preferredEngine: d.engine };
    const { probe, reader, apk } = from;
    if (apk) {
        // A Unity (IL2CPP) game is read by its own objects, any other by its screen; Train finds its way in from its screens.
        return {
            ...shared, url: `android-app://${apk.package}`, ...(apk.activity ? { android: { activity: apk.activity } } : {}), apkUpload: apk.upload,
            perception: apk.unity ? { adapter: "unity" } : { adapter: "pixels", grid: { width: 48 } }, bootMs: apk.unity ? 6000 : 3000, score: { fromState: true, label }, tags: ["android"],
        };
    }
    const wait: number = Math.round(1000 * (Number(d.loading) || 0));
    const loading: Input[] = wait ? [{ waitMs: wait, advanceMs: 500 }] : [];
    const start: Input[] = from.found ?? (d.start === "key" ? [{ press: [d.key], advanceMs: 500 }] : d.start === "click" && d.click ? [{ click: d.click, advanceMs: 500 }] : []);
    const target = probe && targetOf(probe);
    return {
        ...shared, url: reader?.url ?? d.url.trim(),
        // The look at the page is the game's picture until a play leaves one (the server takes it out of the definition).
        ...(from.picture ? { probePicture: from.picture.replace(/\?.*$/, "").split("/").pop() } : {}),
        perception: reader ? { adapter: reader.adapter, read: reader.read, format: reader.format } : { adapter: probe!.suggested },
        ...(probe?.viewport ? { viewport: { width: probe.viewport.width, height: probe.viewport.height } } : {}),
        ...(target?.selector ? { clickTarget: target.selector } : {}),
        // The boot the page was looked at with and the trainer's reader checked its start after (PROBE_BOOT_MS in
        // src/reader/page-reader.ts: keep the two alike), not the default 2.5 s: the start is pressed at the moment it was picked at.
        bootMs: 4000,
        start: [...loading, ...start],
        score: d.scoring === "expression" ? { expression: d.expression.trim(), label } : { fromState: true, label },
        tags: [reader ? "own state" : probe!.suggested],
    };
}
