/**
 * A device frame as the colour grid pixel perception reads in a page (src/devtools-plugin/page/pixels.ts), cell for
 * cell the same arithmetic: each cell the whole-number mean of the pixels it covers, 3 hex digits (4 bits a channel).
 * So an extractor written for a pixels game reads an Android game alike: `{ w, h, box, px }`, `box` the display.
 */

import { RgbFrame } from "./emulator";

const HEX: string = "0123456789abcdef";

export interface ScreenGrid {
    w: number;
    h: number;
    /** The display, in its own pixels (where a touch lands). */
    box: { x: number; y: number; width: number; height: number };
    px: string;
}

/** The grid's height for `width` cells across a frame of this aspect, as the page's adapter makes it (4 rows at least). */
export function gridHeight(width: number, frameWidth: number, frameHeight: number, height?: number): number {
    return Math.max(4, Math.round(typeof height === "number" ? height : (width * frameHeight) / frameWidth));
}

export function rgbToGrid(frame: RgbFrame, display: { width: number; height: number }, width: number, height?: number): ScreenGrid {
    const W2: number = frame.width;
    const H2: number = frame.height;
    const w: number = Math.max(1, Math.round(width));
    const h: number = gridHeight(w, W2, H2, height);
    const data: Buffer = frame.data;
    const cells: string[] = new Array<string>(w * h);
    for (let cy: number = 0; cy < h; cy++) {
        const y0: number = Math.floor((cy * H2) / h);
        const y1: number = Math.max(y0 + 1, Math.floor(((cy + 1) * H2) / h));
        for (let cx: number = 0; cx < w; cx++) {
            const x0: number = Math.floor((cx * W2) / w);
            const x1: number = Math.max(x0 + 1, Math.floor(((cx + 1) * W2) / w));
            let r: number = 0;
            let g: number = 0;
            let b: number = 0;
            for (let y: number = y0; y < y1; y++) {
                for (let x: number = x0, i: number = (y * W2 + x0) * 3; x < x1; x++, i += 3) {
                    r += data[i];
                    g += data[i + 1];
                    b += data[i + 2];
                }
            }
            const n: number = (x1 - x0) * (y1 - y0);
            const half: number = n >> 1;
            cells[cy * w + cx] = HEX[(((r + half) / n) | 0) >> 4] + HEX[(((g + half) / n) | 0) >> 4] + HEX[(((b + half) / n) | 0) >> 4];
        }
    }
    return { w, h, box: { x: 0, y: 0, width: display.width, height: display.height }, px: cells.join("") };
}
