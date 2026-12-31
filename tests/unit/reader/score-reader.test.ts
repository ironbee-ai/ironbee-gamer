import { ScoreReaderWriter } from "../../../src/reader/score-reader";

const line = (text: string, x: number, y: number): { text: string; confidence: number; x: number; y: number; w: number; h: number } => ({ text, confidence: 1, x, y, w: 0.06, h: 0.04 });
const screens = [
    { t: 500, ocr: [line("0", 0.47, 0.08), line("BEST 0", 0.42, 0.15)], raw: null },
    { t: 1000, ocr: [line("2", 0.47, 0.08), line("BEST 0", 0.42, 0.15)], raw: null },
    { t: 1500, ocr: [], raw: null },
    { t: 2000, ocr: [line("GAME OVER", 0.3, 0.4), line("SCORE 2", 0.4, 0.5)], raw: null },
];

describe("the score reader's check", (): void => {
    it("runs the expression over the screens in order, its memory carried, the text as ocr", (): void => {
        const expression: string =
            "(() => { const n = (ocr || []).find((l) => /^[0-9]+$/.test(l.text) && l.y < 0.12); if (n) { memory.last = Number(n.text); } " +
            "const over = (ocr || []).some((l) => /GAME OVER/.test(l.text)); return over ? { score: memory.last || 0, over } : { score: memory.last || 0 }; })()";
        expect(ScoreReaderWriter.check(expression, screens)).toEqual({
            readings: [
                { t: 500, score: 0, over: null },
                { t: 1000, score: 2, over: null },
                { t: 1500, score: 2, over: null },
                { t: 2000, score: 2, over: true },
            ],
        });
    });

    it("refuses one that throws, does not compile, or reads a number from too few screens", (): void => {
        expect(ScoreReaderWriter.check("ocr[0].text.length", screens).problem).toMatch(/at t=1500 ms it threw/);
        expect(ScoreReaderWriter.check("({ score: ", screens).problem).toMatch(/does not compile/);
        expect(ScoreReaderWriter.check("({ score: ocr && ocr.length === 2 && ocr[0].text === '2' ? 2 : null })", screens).problem).toMatch(/read a number on 1 of 4 screens/);
    });
});
