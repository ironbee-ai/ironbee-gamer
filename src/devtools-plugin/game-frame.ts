/**
 * Which of the page's documents the game runs in. Most games are the page itself; a site that shows games by others
 * runs each in a frame of its own (another origin, often put there only once its "Play" is clicked): the page is then
 * the site's, with its own canvases and scripts, and reading it reads the site. The game's is the frame that fills
 * most of the picture and draws on a canvas. Every adapter and the clock are in every frame already (they are init
 * scripts of the browser's context): what changes is where the tools look.
 */

import type { ElementHandle, Frame, Page } from "playwright-core";
import type { GamePageState } from "./state";

/** Frames within frames followed at most (a site's player page, then the game's own). */
const MAX_DEPTH: number = 4;
/** How much of the picture a frame covers at least to be the game's: an advertisement or a chat beside one is less. */
const MIN_SHARE: number = 0.35;

/** The frame element that fills most of the document it is called in, on top of what is there; null for none. */
function bigFrame(minShare: number): Element | null {
    const wide: number = window.innerWidth;
    const high: number = window.innerHeight;
    const seen: Set<Element> = new Set();
    for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]]) {
        let at: Element | null = document.elementFromPoint(wide * fx, high * fy);
        while (at?.shadowRoot) {
            const inner: Element | null = at.shadowRoot.elementFromPoint(wide * fx, high * fy);
            if (!inner || inner === at) {
                break;
            }
            at = inner;
        }
        if (!at || seen.has(at) || !/^i?frame$/i.test(at.localName)) {
            continue;
        }
        seen.add(at);
        const r: DOMRect = at.getBoundingClientRect();
        const w: number = Math.min(r.right, wide) - Math.max(r.left, 0);
        const h: number = Math.min(r.bottom, high) - Math.max(r.top, 0);
        if (w > 0 && h > 0 && w * h >= minShare * wide * high) {
            return at;
        }
    }
    return null;
}

/** The frame that fills most of `parent`'s document, and its element there. */
async function _inner(parent: Frame): Promise<{ frame: Frame; element: ElementHandle<Element> } | undefined> {
    const found: ElementHandle<Element> | null = (await parent.evaluateHandle(bigFrame, MIN_SHARE)).asElement() as ElementHandle<Element> | null;
    const frame: Frame | null | undefined = await found?.contentFrame();
    return found && frame ? { frame, element: found } : undefined;
}

/**
 * The document the game runs in now: a frame found stays the game's for as long as it is on the page; until then it is
 * looked for at every call, as it may come with a click. A page without frames is asked nothing.
 */
export async function gameFrame(page: Page, state: GamePageState): Promise<Frame> {
    const main: Frame = page.mainFrame();
    if (state.gameFrame && !state.gameFrame.isDetached()) {
        return state.gameFrame;
    }
    state.gameFrame = undefined;
    let at: Frame = main;
    try {
        const elements: ElementHandle<Element>[] = [];
        while (elements.length < MAX_DEPTH && at.childFrames().length > 0) {
            const inner: { frame: Frame; element: ElementHandle<Element> } | undefined = await _inner(at);
            if (!inner) {
                break;
            }
            elements.push(inner.element);
            at = inner.frame;
        }
        if (at === main || !(await at.evaluate((): boolean => document.querySelector("canvas") !== null))) {
            return main;
        }
        // A key goes to the document that has the focus: the site's, until the game is clicked.
        for (const element of elements) {
            await element.focus();
        }
    } catch {
        // on its way to another document: looked for again at the next call
        return main;
    }
    state.gameFrame = at;
    return at;
}
