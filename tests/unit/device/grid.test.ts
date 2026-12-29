import { RgbFrame } from "../../../src/device/emulator";
import { gridHeight, rgbToGrid } from "../../../src/device/grid";

function frame(width: number, height: number, colour: (x: number, y: number) => [number, number, number]): RgbFrame {
    const data: Buffer = Buffer.alloc(width * height * 3);
    for (let y: number = 0; y < height; y++) {
        for (let x: number = 0; x < width; x++) {
            data.set(colour(x, y), (y * width + x) * 3);
        }
    }
    return { width, height, data };
}

describe("rgbToGrid", (): void => {
    it("averages each cell's pixels into 3 hex digits, row by row, as the page's pixel grid does", (): void => {
        // Left half orange, right half blue, on a 4×2 frame read as a 2×4 grid... of 2 cells across.
        const f: RgbFrame = frame(4, 2, (x: number): [number, number, number] => (x < 2 ? [255, 136, 0] : [16, 32, 240]));
        const grid = rgbToGrid(f, { width: 720, height: 1280 }, 2, 1);
        expect(grid).toEqual({ w: 2, h: 4, box: { x: 0, y: 0, width: 720, height: 1280 }, px: "f80" + "12f" + "f80" + "12f" + "f80" + "12f" + "f80" + "12f" });
    });

    it("rounds a cell's mean to the nearest whole number before its 4 bits are taken", (): void => {
        // 15 and 16 average to 15.5 → 16 → "1"; 0 and 31 to 15.5 → 16 too.
        const f: RgbFrame = frame(2, 1, (x: number): [number, number, number] => (x === 0 ? [15, 0, 0] : [16, 31, 0]));
        expect(rgbToGrid(f, { width: 2, height: 1 }, 1, 4).px.slice(0, 3)).toBe("110");
    });

    it("takes the grid's height from the frame's aspect unless given, four rows at least", (): void => {
        expect(gridHeight(48, 720, 1280)).toBe(85);
        expect(gridHeight(48, 1280, 100)).toBe(4);
        expect(gridHeight(48, 720, 1280, 30)).toBe(30);
        const grid = rgbToGrid(frame(36, 64, (): [number, number, number] => [0, 0, 0]), { width: 720, height: 1280 }, 9);
        expect([grid.w, grid.h, grid.px.length]).toEqual([9, 16, 9 * 16 * 3]);
    });
});
