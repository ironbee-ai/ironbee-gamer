/**
 * What Android's own views show (a uiautomator dump), for finding the way into a game: the text on the screen and the
 * views a tap can aim at, each where it is as fractions of the screen — a permission dialog, a consent screen, a native
 * menu. What a game draws itself (its SurfaceView) is in no view: the screenshot shows it.
 */

/** What a step of the way in is shown of the screen (the page's look's shape, with taps where a page has selectors). */
export interface ScreenLook {
    text: string;
    /** Views a tap can aim at: their text and where they are (fractions of the screen, their centre). */
    clickables: Array<{ text: string; kind: string; at: { x: number; y: number } }>;
    target: { selector: string; box: { x: number; y: number; width: number; height: number } };
    focused: string | null;
}

const MAX_TEXT_CHARS: number = 1_500;
const MAX_CLICKABLES: number = 30;

function attr(node: string, name: string): string {
    const m: RegExpExecArray | null = new RegExp(`\\s${name}="([^"]*)"`).exec(node);
    return m ? m[1].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&") : "";
}

export function screenLook(xml: string, display: { width: number; height: number }): ScreenLook {
    const texts: string[] = [];
    const clickables: ScreenLook["clickables"] = [];
    let focused: string | null = null;
    for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
        const node: string = m[0];
        const text: string = (attr(node, "text") || attr(node, "content-desc")).replace(/\s+/g, " ").trim();
        if (text) {
            texts.push(text);
        }
        const bounds: RegExpExecArray | null = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attr(node, "bounds"));
        const kind: string = (attr(node, "class").split(".").pop() ?? "").slice(0, 30);
        if (attr(node, "focused") === "true") {
            focused = text || kind;
        }
        const tappable: boolean = attr(node, "clickable") === "true" || /Button|EditText|CheckBox|Switch/.test(kind);
        if (tappable && bounds && clickables.length < MAX_CLICKABLES) {
            const [x1, y1, x2, y2] = bounds.slice(1, 5).map(Number);
            if (x2 > x1 && y2 > y1) {
                const round: (v: number) => number = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
                clickables.push({ text: text.slice(0, 40), kind, at: { x: round((x1 + x2) / 2 / display.width), y: round((y1 + y2) / 2 / display.height) } });
            }
        }
    }
    return {
        text: texts.join(" · ").slice(0, MAX_TEXT_CHARS),
        clickables,
        target: { selector: "the screen", box: { x: 0, y: 0, width: display.width, height: display.height } },
        focused,
    };
}
