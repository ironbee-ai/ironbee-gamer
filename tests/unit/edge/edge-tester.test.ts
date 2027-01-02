import { OpenRequest, StepRequest, StepResult } from "../../../src/devtools/protocol";
import { EdgeTester, EdgeTestOptions, pngSize, watchedRead } from "../../../src/edge/edge-tester";
import { EdgeReport, EdgeResult, EdgeVerdict, FindingKind } from "../../../src/edge/types";
import { Profile } from "../../../src/game/types";
import { RunProgress } from "../../../src/run/progress";
import { FakeGame, fakeGameDefinition, fakeProfile } from "../../helpers/fake-game";

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import vm from "vm";

const TEACHER: string = 'function teach(state) { return !state.air && state.dx > 10 && state.dx < 40 ? "JUMP" : "NOOP"; }';
const CRASH: string = 'function drive(input) { return { hold: [], happened: input.score.over ? "hit it" : null }; }';

const noWait: (ms: number) => Promise<void> = async (): Promise<void> => undefined;

/** A PNG's first bytes: all that its size is read from. */
function png(width: number, height: number): Buffer {
    const head: Buffer = Buffer.alloc(24);
    head.write("\u0089PNG\r\n\u001a\n", 0, "latin1");
    head.writeUInt32BE(width, 16);
    head.writeUInt32BE(height, 20);
    return head;
}

/** The runner with pictures, a `watch` as the page would read it, and the errors a test asks for. */
class TestedGame extends FakeGame {
    static games: TestedGame[] = [];
    static pageError: string | undefined;
    /** This many opens fail first (a busy machine). */
    static failOpens: number = 0;
    /** What was sent on each tick of play. */
    readonly sent: StepRequest[] = [];
    private watched: boolean = false;
    private badWatch: boolean = false;

    constructor() {
        super();
        TestedGame.games.push(this);
    }

    override async open(request: OpenRequest): ReturnType<FakeGame["open"]> {
        if (TestedGame.failOpens > 0) {
            TestedGame.failOpens--;
            throw new Error("Timeout 45000ms exceeded");
        }
        this.watched = request.read?.includes("out.watch") === true;
        this.badWatch = request.read?.includes("nowhere") === true;
        return super.open(request);
    }

    override async step(request: StepRequest): Promise<StepResult> {
        if (request.observe === false) {
            this.sent.push(request);
        }
        const result: StepResult = await super.step(request);
        const seen: StepResult = this.watched && request.observe !== false ? { ...result, raw: { raw: result.raw, watch: this.badWatch ? null : { t: this.t }, ...(this.badWatch ? { watchError: "nowhere is not defined" } : {}) } } : result;
        return TestedGame.pageError && this.t > 500 ? { ...seen, pageError: TestedGame.pageError } : seen;
    }

    override async screenshot(...[dir, name]: string[]): Promise<string> {
        const file: string = path.join(dir, `${name}.png`);
        writeFileSync(file, png(200, 100));
        return file;
    }
}

interface Script {
    plan: Record<string, unknown>;
    judge?: (prompt: string) => Record<string, unknown>;
    repair?: Record<string, unknown>;
    again?: boolean[];
    spot?: Record<string, unknown>;
}

/** A trainer that answers each kind of prompt. */
function trainer(script: Script): { ask: (prompt: string) => Promise<string>; prompts: string[] } {
    const prompts: string[] = [];
    return {
        prompts,
        ask: async (prompt: string): Promise<string> => {
            prompts.push(prompt);
            if (prompt.includes("THINK LIKE A TESTER")) {
                return JSON.stringify(script.plan);
            }
            if (prompt.includes("Some did not get there")) {
                return JSON.stringify(script.repair ?? { cases: [] });
            }
            if (prompt.includes("THE SECOND TRY")) {
                return JSON.stringify({ again: script.again ?? [] });
            }
            if (prompt.includes("show them where to look")) {
                return JSON.stringify(script.spot ?? {});
            }
            return JSON.stringify(script.judge?.(prompt) ?? { verdict: "ok", seen: "As it should." });
        },
    };
}

describe("EdgeTester", () => {
    let dir: string;
    const profile: Profile = fakeProfile({ teacher: TEACHER });

    beforeEach(() => {
        dir = mkdtempSync(path.join(tmpdir(), "ibgamer-edge-"));
        TestedGame.games = [];
        TestedGame.pageError = undefined;
        TestedGame.failOpens = 0;
    });

    afterEach(() => {
        rmSync(dir, { recursive: true, force: true });
    });

    function test(asked: { ask: (prompt: string) => Promise<string> }, options: Partial<EdgeTestOptions> = {}): Promise<EdgeReport> {
        return new EdgeTester({ sleep: noWait, openBrowser: (): TestedGame => new TestedGame(), ask: asked.ask }).test({ game: fakeGameDefinition(), profile, workDir: dir, ...options });
    }

    function result(report: EdgeReport, id: string): EdgeResult {
        return report.results.find((r: EdgeResult): boolean => r.id === id) as EdgeResult;
    }

    it("tries a match on a server with its clock running: unseeded, its game time the time that passed, the others in it thought of", async () => {
        const asked: ReturnType<typeof trainer> = trainer({ plan: { understood: "A match.", cases: [{ id: "wait", title: "Waits", script: "function drive(i) { return i.ms > 300 ? { happened: 'waited', done: true } : { hold: [] }; }", seconds: 1, afterSeconds: 0 }], more: [] } });
        class Served extends TestedGame {
            override async step(request: StepRequest): Promise<StepResult> {
                await new Promise((r: (v: unknown) => void): unknown => setTimeout(r, request.advanceMs ?? 0));
                return super.step(request);
            }
        }
        const report: EdgeReport = await new EdgeTester({ openBrowser: (): TestedGame => new Served(), ask: asked.ask }).test({ game: { ...fakeGameDefinition(), online: true }, profile, workDir: dir, cases: 1, maxSeconds: 1 });
        expect(result(report, "wait").happenedAtMs).toBeGreaterThan(300);
        const played: TestedGame[] = TestedGame.games.filter((g: TestedGame): boolean => g.sent.length > 0);
        expect(played.every((g: TestedGame): boolean => g.opened[0].freezeClock === false && g.opened[0].seed === undefined)).toBe(true);
        // A tick is what is left of it: never more than the tick, and the whole no longer than the clock.
        expect(asked.prompts.find((p: string): boolean => p.includes("THINK LIKE A TESTER"))).toContain("Try nothing that spoils it for them");
    });

    it("plays normally, tries each case from a fresh load, judges it from its pictures and keeps the report", async () => {
        const asked: ReturnType<typeof trainer> = trainer({ plan: { understood: "A runner.", watch: "window.fake.t", cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }], more: ["Something else"] } });
        const phases: string[] = [];
        const report: EdgeReport = await test(asked, { cases: 1, onPhase: (p: string): void => void phases.push(p) });

        expect(report.results.map((r: EdgeResult): string => r.id)).toEqual(["normal-play", "crash"]);
        const crash: EdgeResult = result(report, "crash");
        expect(crash.verdict).toBe(EdgeVerdict.OK);
        expect(crash.tries).toBe(1);
        expect(crash.shots.every((s: { file: string }): boolean => existsSync(path.join(dir, s.file)))).toBe(true);
        expect(crash.shots.some((s: { label: string }): boolean => s.label === "the game says it is over")).toBe(true);
        expect(report.untried).toEqual(["Something else"]);
        // The rules jumped in the normal play and while the scripts were checked; the case let the obstacle come.
        const jumped: (g: TestedGame) => boolean = (g: TestedGame): boolean => g.steps.some((s: StepRequest): boolean => s.hold?.includes("Space") === true);
        expect(TestedGame.games.filter(jumped)).toHaveLength(2);
        expect(crash.happenedAtMs).toBeGreaterThan(0);
        expect(TestedGame.games.every((g: TestedGame): boolean => g.closed)).toBe(true);
        const judged: string = asked.prompts.find((p: string): boolean => p.includes("THE CASE: Runs into it")) as string;
        expect(judged).toContain("./cases/crash/shot-1.png");
        expect(judged).toContain("./cases/normal-play/shot-1.png");
        expect(readFileSync(path.join(dir, "edge-report.md"), "utf-8")).toContain("### Runs into it");
        expect(phases[0]).toContain("playing the game normally");
    });

    it("writes a script that missed again, once, and says what the game never lets happen", async () => {
        const never: string = "function drive() { return null; }";
        const asked: ReturnType<typeof trainer> = trainer({
            plan: { cases: [{ id: "crash", title: "Runs into it", script: never, seconds: 3 }, { id: "back", title: "Runs backwards", script: never, seconds: 2 }] },
            repair: { cases: [{ id: "crash", script: CRASH }, { id: "back", impossible: "x never falls" }] },
            judge: (prompt: string): Record<string, unknown> => (prompt.includes("x never falls") ? { verdict: "impossible", seen: "It only runs on." } : { verdict: "ok", seen: "Hit." }),
        });
        const report: EdgeReport = await test(asked);
        expect(result(report, "crash")).toMatchObject({ verdict: EdgeVerdict.OK, tries: 2 });
        expect(result(report, "back")).toMatchObject({ verdict: EdgeVerdict.IMPOSSIBLE, tries: 1 });
    });

    it("goes on round after round, each planned from the last one's results, until the trainer names nothing more", async () => {
        const plans: Array<Record<string, unknown>> = [
            { understood: "A runner.", watch: "window.fake.t", cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }], more: ["Lands on it"] },
            { cases: [{ id: "crash", title: "Lands on it", script: CRASH, seconds: 5 }], more: [] },
        ];
        const prompts: string[] = [];
        const rest: ReturnType<typeof trainer> = trainer({ plan: {} });
        const overall: number[] = [];
        const report: EdgeReport = await test(
            {
                ask: async (p: string): Promise<string> => {
                    if (!p.includes("THINK LIKE A TESTER")) {
                        return rest.ask(p);
                    }
                    prompts.push(p);
                    return JSON.stringify(plans.shift());
                },
            },
            { onProgress: (p: RunProgress): void => void overall.push(p.overall) }
        );
        expect(report.results.map((r: EdgeResult): string => r.id)).toEqual(["normal-play", "crash", "crash-2"]);
        expect(report.untried).toEqual([]);
        expect(report.understood).toBe("A runner.");
        expect(prompts).toHaveLength(2);
        expect(prompts[0]).toContain("You decide how many cases this game has");
        expect(prompts[1]).toContain("Runs into it: ok. As it should.");
        expect(prompts[1]).toContain("Named to be tried next: Lands on it");
        expect(overall).toEqual([...overall].sort((a: number, b: number): number => a - b));
        expect(overall[overall.length - 1]).toBe(1);
    });

    it("keeps the first round's results when a later one cannot be planned", async () => {
        const asked: ReturnType<typeof trainer> = trainer({ plan: { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }], more: ["Lands on it"] } });
        let plans: number = 0;
        const report: EdgeReport = await test({ ask: async (p: string): Promise<string> => (p.includes("THINK LIKE A TESTER") && ++plans > 1 ? Promise.reject(new Error("out of time")) : asked.ask(p)) });
        expect(report.results.map((r: EdgeResult): string => r.id)).toEqual(["normal-play", "crash"]);
        expect(report.untried).toEqual(["Lands on it"]);
    });

    it("tries again a case whose script said it happened when the judge sees it had not", async () => {
        const wrong: string = 'function drive(input) { return { hold: [], happened: input.ms > 300 ? "hit it" : null }; }';
        const asked: ReturnType<typeof trainer> = trainer({
            plan: { cases: [{ id: "crash", title: "Runs into it", script: wrong, seconds: 5, afterSeconds: 0 }] },
            repair: { cases: [{ id: "crash", script: CRASH }] },
            judge: (prompt: string): Record<string, unknown> => (prompt.includes("THE CASE: Runs into it") && prompt.includes("was not over") ? { verdict: "missed", seen: "It stood far from it." } : { verdict: "ok", seen: "Hit." }),
        });
        const report: EdgeReport = await test(asked);
        expect(report.results.map((r: EdgeResult): string => r.id)).toEqual(["normal-play", "crash"]);
        expect(result(report, "crash")).toMatchObject({ verdict: EdgeVerdict.OK, seen: "Hit.", tries: 2 });
        expect(asked.prompts.find((p: string): boolean => p.includes("Some did not get there"))).toContain("but it had not: It stood far from it.");
    });

    it("corrects a watch expression that throws and a script that fails before any case is played", async () => {
        const asked: ReturnType<typeof trainer> = trainer({
            plan: { watch: "nowhere.t", cases: [{ id: "crash", title: "Runs into it", script: "function drive(input) { return input.watch.t.x.y; }", seconds: 5 }] },
            repair: { watch: "window.fake.t", cases: [{ id: "crash", script: CRASH }] },
        });
        const report: EdgeReport = await test(asked);
        expect(result(report, "crash")).toMatchObject({ verdict: EdgeVerdict.OK, tries: 1 });
        const repairs: string[] = asked.prompts.filter((p: string): boolean => p.includes("Some did not get there"));
        expect(repairs).toHaveLength(1);
        expect(repairs[0]).toContain("IT FAILED: nowhere is not defined");
    });

    it("looks for a fault a second time, and says when it does not show again", async () => {
        const asked: ReturnType<typeof trainer> = trainer({
            plan: { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] },
            judge: (prompt: string): Record<string, unknown> =>
                prompt.includes("THE CASE: Runs into it") ? { verdict: "bug", seen: "It sank.", findings: [{ kind: "visual", severity: "high", what: "Half of it is under the ground" }, { kind: "behaviour", severity: "low", what: "The score went on" }] } : { verdict: "ok", seen: "Fine." },
            again: [true, false],
        });
        const report: EdgeReport = await test(asked, { low: true });
        expect(result(report, "crash").findings.map((f: { again?: boolean }): boolean | undefined => f.again)).toEqual([true, false]);
        expect(result(report, "crash").tries).toBe(2);
        expect(readFileSync(path.join(dir, "edge-report.md"), "utf-8")).toContain("seen once, not the second time");
    });

    it("reports no fault of low severity unless they are asked for: not judged one, not looked for again, not in the report", async () => {
        const low: Record<string, unknown> = { kind: "visual", severity: "low", what: "One pixel is off" };
        const asked: ReturnType<typeof trainer> = trainer({
            plan: { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }, { id: "both", title: "Runs into it twice", script: CRASH, seconds: 5 }] },
            judge: (prompt: string): Record<string, unknown> =>
                prompt.includes("THE CASE: Runs into it twice")
                    ? { verdict: "bug", seen: "It sank.", findings: [low, { kind: "visual", severity: "high", what: "Half of it is under the ground" }] }
                    : prompt.includes("THE CASE: Runs into it")
                        ? { verdict: "bug", seen: "One pixel.", findings: [low] }
                        : { verdict: "ok", seen: "Fine." },
            again: [true],
        });
        const report: EdgeReport = await test(asked);
        expect(result(report, "crash")).toMatchObject({ verdict: EdgeVerdict.OK, findings: [], seen: "", tries: 1 });
        expect(result(report, "both").findings.map((f: { what: string }): string => f.what)).toEqual(["Half of it is under the ground"]);
        expect(readFileSync(path.join(dir, "edge-report.md"), "utf-8")).not.toContain("pixel");
        expect(asked.prompts.find((p: string): boolean => p.includes("THE CASE: Runs into it"))).toContain("SMALL FAULTS ARE NOT WANTED");
        expect(asked.prompts.filter((p: string): boolean => p.includes("THE SECOND TRY"))).toHaveLength(1);
    });

    it("keeps the seconds of a fault as a video, and lets every other recording go", async () => {
        /** A recorder that writes a file: no ffmpeg can read it, so the recording itself is what a fault keeps. */
        class FilmedGame extends TestedGame {
            private film: string = "";

            override async startRecording(into?: string): Promise<void> {
                this.film = path.join(into as string, `film-${TestedGame.games.indexOf(this)}.webm`);
                writeFileSync(this.film, "webm");
            }

            override async stopRecording(): Promise<{ filePath: string; startedAt: number }> {
                return { filePath: this.film, startedAt: Date.now() - 100 };
            }
        }
        const asked: ReturnType<typeof trainer> = trainer({
            plan: { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] },
            judge: (prompt: string): Record<string, unknown> => (prompt.includes("THE CASE: Runs into it") ? { verdict: "bug", seen: "It sank.", findings: [{ kind: "visual", severity: "high", what: "Half of it is under the ground" }] } : { verdict: "ok", seen: "Fine." }),
            again: [false],
        });
        const report: EdgeReport = await new EdgeTester({ sleep: noWait, openBrowser: (): TestedGame => new FilmedGame(), ask: asked.ask }).test({ game: fakeGameDefinition(), profile, workDir: dir });
        const file: string = result(report, "crash").findings[0].clip?.file as string;
        expect(file).toMatch(/^cases\/crash\/film-\d+\.webm$/);
        expect(result(report, "crash").findings[0].clip?.later).toBeUndefined();
        const films: string[] = (readdirSync(dir, { recursive: true }) as string[]).filter((f: string): boolean => f.endsWith(".webm"));
        expect(films).toEqual([file]);
        expect(readFileSync(path.join(dir, "edge-report.md"), "utf-8")).toContain(`([video](${file}))`);
    });

    it("marks where each fault is, in the picture that shows it plainest, and leaves nothing of the looking behind", async () => {
        const plan: Record<string, unknown> = { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] };
        const judge: (prompt: string) => Record<string, unknown> = (prompt: string): Record<string, unknown> => (prompt.includes("THE CASE: Runs into it") ? { verdict: "bug", seen: "It sank.", findings: [{ kind: "visual", severity: "high", what: "Half of it is under the ground", shot: "cases/crash/shot-1.png" }] } : { verdict: "ok", seen: "Fine." });
        const report: EdgeReport = await test(trainer({ plan, judge, again: [true], spot: { label: "Half under the ground", picture: "cases/crash/shot-2.png", inPicture: [20, 50, 60, 100] } }));
        expect(result(report, "crash").findings[0]).toMatchObject({ shot: "cases/crash/shot-2.png", spot: { label: "Half under the ground", box: { x: 0.1, y: 0.5, width: 0.2, height: 0.5 } } });
        expect(readdirSync(dir).filter((f: string): boolean => f.startsWith("spot-"))).toEqual([]);
        // An answer that is of no use leaves the fault as it was.
        expect(result(await test(trainer({ plan, judge, again: [true] })), "crash").findings[0]).toMatchObject({ shot: "cases/crash/shot-1.png" });
        expect(pngSize(path.join(dir, "nowhere.png"))).toBeUndefined();
    });

    it("films the faults of a test kept before videos: each case again as it was, no trainer asked", async () => {
        const plan: Record<string, unknown> = { watch: "window.fake.t", cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] };
        const report: EdgeReport = await test(
            trainer({ plan, judge: (prompt: string): Record<string, unknown> => (prompt.includes("THE CASE: Runs into it") ? { verdict: "bug", seen: "It sank.", findings: [{ kind: "visual", severity: "high", what: "Half of it is under the ground" }] } : { verdict: "ok", seen: "Fine." }), again: [true] })
        );
        expect(result(report, "crash").findings[0].clip).toBeUndefined();
        class FilmedGame extends TestedGame {
            override async stopRecording(): Promise<{ filePath: string; startedAt: number }> {
                const filePath: string = path.join(dir, "film.webm");
                writeFileSync(filePath, "webm");
                return { filePath, startedAt: Date.now() - 100 };
            }
        }
        // Kept as the first tests were: what it watches is in the plan alone.
        const tryFile: string = path.join(dir, path.dirname(result(report, "crash").shots[0].file), "try.json");
        const kept: { case: { watch?: string } } = JSON.parse(readFileSync(tryFile, "utf-8")) as { case: { watch?: string } };
        delete kept.case.watch;
        writeFileSync(tryFile, JSON.stringify(kept));
        const filmed: number = await new EdgeTester({ sleep: noWait, openBrowser: (): TestedGame => new FilmedGame(), ask: (): Promise<string> => Promise.reject(new Error("asked")) }).filmReport({ game: fakeGameDefinition(), profile, workDir: dir }, report);
        expect(filmed).toBe(1);
        expect(result(report, "crash").findings[0].clip).toMatchObject({ later: true });
    });

    it("reports what the page's own code threw, whatever the judge says — not this app's own clock", async () => {
        TestedGame.pageError = "x is undefined";
        const plan: Record<string, unknown> = { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] };
        const report: EdgeReport = await test(trainer({ plan }));
        expect(result(report, "crash")).toMatchObject({ verdict: EdgeVerdict.BUG, findings: [{ kind: FindingKind.ERROR, what: expect.stringContaining("x is undefined") as string }] });
        TestedGame.pageError = "game time ran short: 12 of 96 ms";
        expect(result(await test(trainer({ plan })), "crash").verdict).toBe(EdgeVerdict.OK);
    });

    it("keeps what it has when it is stopped, and names what it did not try", async () => {
        const abort: AbortController = new AbortController();
        const asked: ReturnType<typeof trainer> = trainer({ plan: { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }, { id: "second", title: "The second", script: CRASH, seconds: 5 }] } });
        const report: EdgeReport = await test(asked, {
            signal: abort.signal,
            onPhase: (p: string): void => {
                if (p.startsWith("case 2")) {
                    abort.abort();
                }
            },
        });
        expect(report.stopped).toBe(true);
        expect(report.untried).toEqual(["The second"]);
    });

    it("plays the rules as a play does: a click on every decision, none on a frame not asked about, the last decision standing", async () => {
        const clicks: (askWhen?: string) => Promise<StepRequest[]> = async (askWhen?: string): Promise<StepRequest[]> => {
            TestedGame.games = [];
            const base: Profile = fakeProfile({ teacher: "function teach() { return 'FLAP'; }", ...(askWhen ? { askWhen } : {}) });
            const flapping: Profile = { ...base, actions: [{ id: "NOOP", description: "nothing" }, { id: "FLAP", description: "flap", click: true }] };
            await test(trainer({ plan: { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] } }), { profile: flapping });
            return (TestedGame.games.find((g: TestedGame): boolean => g.sent.length > 2) as TestedGame).sent.filter((s: StepRequest): boolean => !s.settle).slice(0, 5);
        };
        expect((await clicks()).map((s: StepRequest): unknown => s.click)).toEqual([true, true, true, true, true]);
        // Only the first frame, which has no decision before it, is asked about.
        expect((await clicks("false")).map((s: StepRequest): unknown => s.click)).toEqual([true, undefined, undefined, undefined, undefined]);
    });

    it("opens a page that did not open once more, and gives up when it still does not", async () => {
        const plan: Record<string, unknown> = { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] };
        TestedGame.failOpens = 1;
        const lines: string[] = [];
        expect((await test(trainer({ plan }), { onLog: (l: string): void => void lines.push(l) })).results).toHaveLength(2);
        expect(lines.join()).not.toContain("could not be read");
        TestedGame.failOpens = 4;
        await expect(test(trainer({ plan }))).rejects.toThrow("the game could not be played: Timeout");
        expect(TestedGame.games.every((g: TestedGame): boolean => g.closed)).toBe(true);
    });

    it("says a case failed when it could not be judged, and goes on", async () => {
        const plan: Record<string, unknown> = { cases: [{ id: "crash", title: "Runs into it", script: CRASH, seconds: 5 }] };
        const asked: ReturnType<typeof trainer> = trainer({ plan });
        const report: EdgeReport = await test({ ask: async (p: string): Promise<string> => (p.includes("THE CASE: Runs into it") ? "no idea" : asked.ask(p)) });
        expect(result(report, "crash")).toMatchObject({ verdict: EdgeVerdict.FAILED, seen: expect.stringContaining("not judged") as string });
    });
});

describe("watchedRead", () => {
    it("reads both, neither's error costing the other", () => {
        expect(vm.runInNewContext(watchedRead("a.b", "1 + 1"), {})).toEqual({ raw: null, rawError: "a is not defined", watch: 2 });
        expect(vm.runInNewContext(watchedRead("({ x: 3 })", "gone.y"), {})).toEqual({ raw: { x: 3 }, watch: null, watchError: "gone is not defined" });
        expect(vm.runInNewContext(watchedRead(undefined, "7"), {})).toEqual({ raw: null, watch: 7 });
    });
});
