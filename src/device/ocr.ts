/**
 * A screen's text, for an Android game's score: macOS's own text recognition (Vision), a small Swift program compiled on
 * first use into <home>/bin and kept running — one PNG path a line in, one JSON line out. Read whole, the screen gives
 * its lines with where each is: an isolated digit cut out alone was missed (Stack Tower's "0", BlastOff's "★0"), the same
 * digit on the whole screen read right ("0", "BEST 0"). ~110–150 ms a 720×1280 screen once warm (the first ~1 s).
 */

import { ChildProcess, execFile, spawn } from "child_process";
import { createHash } from "crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { homedir, tmpdir } from "os";
import { join } from "path";

/** A line of text on the screen, and where it is: fractions of the screen from its top left. */
export interface OcrLine {
    text: string;
    confidence: number;
    x: number;
    y: number;
    w: number;
    h: number;
}

/** The program (Swift), compiled by swiftc — Xcode's command line tools. */
const OCR_SWIFT: string = String.raw`// IronBee Gamer's screen reader (src/device/ocr.ts): one PNG path a line in, one JSON line out —
// {"lines": [{"text", "confidence", "x", "y", "w", "h"}]} (fractions from the top left) or {"error": "..."}.
import AppKit
import Foundation
import Vision

func read(_ path: String) -> [String: Any] {
    guard let image = NSImage(contentsOfFile: path), let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        return ["error": "not an image: \(path)"]
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    // Digits and short labels: no dictionary to correct them towards.
    request.usesLanguageCorrection = false
    request.minimumTextHeight = 0
    do {
        try VNImageRequestHandler(cgImage: cg, options: [:]).perform([request])
    } catch {
        return ["error": "\(error)"]
    }
    var lines: [[String: Any]] = []
    for observation in request.results ?? [] {
        guard let best = observation.topCandidates(1).first else { continue }
        let box = observation.boundingBox
        lines.append([
            "text": best.string, "confidence": Double(best.confidence),
            "x": Double(box.minX), "y": Double(1 - box.maxY), "w": Double(box.width), "h": Double(box.height),
        ])
    }
    return ["lines": lines]
}

while let line = readLine() {
    let out = read(line.trimmingCharacters(in: .whitespaces))
    let data = (try? JSONSerialization.data(withJSONObject: out)) ?? Data("{\"error\":\"unwritable\"}".utf8)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}
`;

/** Where the compiled reader is kept: <home>/bin, named by its source's hash (a new source compiles anew). */
export function ocrBinaryPath(home: string = process.env.IBGAMER_HOME || join(homedir(), ".ibgamer")): string {
    const hash: string = createHash("sha256").update(OCR_SWIFT).digest("hex").slice(0, 12);
    return join(home, "bin", `ibgamer-ocr-${hash}`);
}

function compile(binary: string): Promise<void> {
    mkdirSync(join(binary, ".."), { recursive: true });
    const dir: string = mkdtempSync(join(tmpdir(), "ibgamer-ocr-"));
    const source: string = join(dir, "ocr.swift");
    writeFileSync(source, OCR_SWIFT);
    return new Promise<void>((resolve: () => void, reject: (err: Error) => void): void => {
        execFile("swiftc", ["-O", source, "-o", binary], { timeout: 300_000 }, (err: Error | null, _out: string, stderr: string): void => {
            rmSync(dir, { recursive: true, force: true });
            if (err) {
                reject(new Error(`compiling the screen reader needs swiftc (Xcode's command line tools: xcode-select --install): ${(stderr || err.message).trim().split("\n").pop()}`));
            } else {
                resolve();
            }
        });
    });
}

/** The screen reader, kept running: one picture read at a time. */
export class ScreenText {
    private child: ChildProcess | undefined;
    private buffer: string = "";
    private queue: Promise<unknown> = Promise.resolve();
    private waiter: ((line: string) => void) | undefined;
    private ready: Promise<void> | undefined;
    private readonly dir: string = mkdtempSync(join(tmpdir(), "ibgamer-ocr-in-"));
    private n: number = 0;

    private start(): Promise<void> {
        this.ready ??= (async (): Promise<void> => {
            if (process.platform !== "darwin") {
                throw new Error("reading a screen's text needs macOS (its Vision framework)");
            }
            const binary: string = ocrBinaryPath();
            if (!existsSync(binary)) {
                await compile(binary);
            }
            const child: ChildProcess = spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"] });
            child.stdout?.setEncoding("utf8");
            child.stdout?.on("data", (chunk: string): void => {
                this.buffer += chunk;
                let at: number;
                while ((at = this.buffer.indexOf("\n")) >= 0 && this.waiter) {
                    const line: string = this.buffer.slice(0, at);
                    this.buffer = this.buffer.slice(at + 1);
                    const done: (line: string) => void = this.waiter;
                    this.waiter = undefined;
                    done(line);
                }
            });
            child.on("error", (): void => undefined);
            child.unref();
            for (const stream of [child.stdin, child.stdout] as Array<{ unref?: () => void } | null>) {
                stream?.unref?.();
            }
            this.child = child;
        })();
        return this.ready;
    }

    /** The text on a picture (a PNG), line by line with where each is. */
    read(png: Buffer, timeoutMs: number = 10_000): Promise<OcrLine[]> {
        const next: Promise<OcrLine[]> = this.queue.then(async (): Promise<OcrLine[]> => {
            await this.start();
            const file: string = join(this.dir, `screen-${++this.n % 4}.png`);
            writeFileSync(file, png);
            const line: string = await new Promise<string>((resolve: (line: string) => void, reject: (err: Error) => void): void => {
                const timer: NodeJS.Timeout = setTimeout((): void => {
                    this.waiter = undefined;
                    reject(new Error(`the screen reader did not answer in ${timeoutMs} ms`));
                }, timeoutMs);
                this.waiter = (l: string): void => {
                    clearTimeout(timer);
                    resolve(l);
                };
                this.child?.stdin?.write(`${file}\n`);
            });
            const out: { lines?: OcrLine[]; error?: string } = JSON.parse(line) as { lines?: OcrLine[]; error?: string };
            if (out.error) {
                throw new Error(`the screen reader: ${out.error}`);
            }
            const round: (v: number) => number = (v: number): number => Math.round(v * 1000) / 1000;
            return (out.lines ?? []).map((l: OcrLine): OcrLine => ({ text: l.text, confidence: round(l.confidence), x: round(l.x), y: round(l.y), w: round(l.w), h: round(l.h) }));
        });
        this.queue = next.catch((): void => undefined);
        return next;
    }

    close(): void {
        this.child?.stdin?.end();
        this.child?.kill();
        this.child = undefined;
        rmSync(this.dir, { recursive: true, force: true });
    }
}
