/**
 * `game_probe` and `game_sprite-crops`: what adding and training a game need
 * to look at — which rendering tech a page uses (after a `game_open` with the
 * probe adapter), and what a recorded sprite looks like.
 */

import { adapterReadExpression, Adapter, GameTool, PAGE_NAMESPACE, ProbeResult, SpriteCropsResult } from "../devtools/protocol";
import { pluginApi } from "./api";
import { gameFrame } from "./game-frame";
import { pageState } from "./state";
import type { Frame } from "playwright-core";
import type { BrowserToolSessionContext, Tool, ToolInput, ToolInputSchema, ToolOutput, ToolOutputSchema } from "./host";

const MAX_CROPS: number = 200;
/** A script longer than this, or past this much in all, is left out of a probe's sources (characters); how long one may take to come. */
const MAX_SOURCE_CHARS: number = 12_000_000;
const MAX_SOURCES_CHARS: number = 40_000_000;
const SOURCE_TIMEOUT_MS: number = 20_000;

/**
 * The scripts of the page's own origin, asked for by the page itself: a site that gives its files only to the page it
 * let in (a cookie, a signed address) refuses them to this process. What does not come is left out.
 */
async function pageSources(limits: { urls: string[]; each: number; all: number; timeoutMs: number }): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    let chars: number = 0;
    await Promise.all(
        limits.urls
            .filter((url: string): boolean => {
                try {
                    return new URL(url).origin === location.origin;
                } catch {
                    return false;
                }
            })
            .map(async (url: string): Promise<void> => {
                try {
                    const response: Response = await fetch(url, { cache: "force-cache", signal: AbortSignal.timeout(limits.timeoutMs) });
                    const text: string = response.ok ? await response.text() : "";
                    if (text && text.length <= limits.each && chars + text.length <= limits.all) {
                        chars += text.length;
                        out[url] = text;
                    }
                } catch {
                    // not given to the page either
                }
            })
    );
    return out;
}

export class ProbeGame implements Tool {
    name(): string {
        return GameTool.PROBE;
    }

    description(): string {
        return "Which canvases, drawing calls and engines the page opened with the probe adapter uses, and the perception adapter that fits.";
    }

    inputSchema(): ToolInputSchema {
        const z: typeof import("zod").z = pluginApi().z;
        return {
            sources: z.boolean().optional().describe("With the text of the scripts of the page's own origin."),
        };
    }

    outputSchema(): ToolOutputSchema {
        const z: typeof import("zod").z = pluginApi().z;
        return {
            title: z.string(),
            url: z.string(),
            viewport: z.object({ width: z.number(), height: z.number() }).optional(),
            canvases: z.array(
                z.object({
                    width: z.number(),
                    height: z.number(),
                    context: z.string().optional(),
                    box: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
                    selector: z.string().optional(),
                })
            ),
            body: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }).optional(),
            calls: z.record(z.number()),
            engines: z.array(z.string()),
            suggested: z.nativeEnum(Adapter).optional(),
            bodyText: z.string(),
            scripts: z.array(z.string()).optional(),
            inlineScripts: z.array(z.string()).optional(),
            sources: z.record(z.string()).optional(),
            globals: z.array(z.string()).optional(),
        };
    }

    async handle(context: BrowserToolSessionContext, input: ToolInput): Promise<ToolOutput> {
        const args: { sources?: boolean } = input as { sources?: boolean };
        const frame: Frame = await gameFrame(context.page, pageState(context));
        const probe: ProbeResult | undefined = (await frame.evaluate(
            `window.${PAGE_NAMESPACE} && window.${PAGE_NAMESPACE}.probe ? ${adapterReadExpression(Adapter.PROBE)} : undefined`
        )) as ProbeResult | undefined;
        if (!probe) {
            throw new Error(`the page was not opened with the ${Adapter.PROBE} adapter`);
        }
        if (args.sources) {
            const limits: Parameters<typeof pageSources>[0] = { urls: probe.scripts ?? [], each: MAX_SOURCE_CHARS, all: MAX_SOURCES_CHARS, timeoutMs: SOURCE_TIMEOUT_MS };
            probe.sources = await frame.evaluate(pageSources, limits).catch((): Record<string, string> => ({}));
        }
        return { ...probe };
    }
}

export class SpriteCrops implements Tool {
    name(): string {
        return GameTool.SPRITE_CROPS;
    }

    description(): string {
        return "PNG crops of sprites the canvas2d adapter recorded, by sprite key (\"<imageId>:<sx>,<sy>,<sw>,<sh>\").";
    }

    inputSchema(): ToolInputSchema {
        const z: typeof import("zod").z = pluginApi().z;
        return {
            keys: z.array(z.string()).max(MAX_CROPS).describe("Sprite keys."),
        };
    }

    outputSchema(): ToolOutputSchema {
        const z: typeof import("zod").z = pluginApi().z;
        return {
            crops: z.record(z.string()),
        };
    }

    async handle(context: BrowserToolSessionContext, input: ToolInput): Promise<ToolOutput> {
        const args: { keys: string[] } = input as { keys: string[] };
        const crops: Record<string, string> = (await (await gameFrame(context.page, pageState(context))).evaluate(
            ({ ns, keys }: { ns: string; keys: string[] }): Record<string, string> => {
                const rec: { crop?: (key: string) => string | undefined } | undefined = (window as any)[ns]?.canvas2d;
                const out: Record<string, string> = {};
                for (const key of keys) {
                    try {
                        const url: string | undefined = rec?.crop?.(key);
                        if (url) {
                            out[key] = url;
                        }
                    } catch {
                        // a source that cannot be read back (a tainted image)
                    }
                }
                return out;
            },
            { ns: PAGE_NAMESPACE, keys: args.keys }
        )) as Record<string, string>;
        const result: SpriteCropsResult = { crops };
        return { ...result };
    }
}
