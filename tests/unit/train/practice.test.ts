import { GameAction, GameDefinition, Profile } from "../../../src/game/types";
import { GameFrame } from "../../../src/play/player";
import { PracticeGround, PracticeStretch } from "../../../src/play/sandbox";
import { readKnobs } from "../../../src/train/knobs";
import {
    checkGround,
    GroundCheck,
    GroundJob,
    GroundPool,
    groundPrompt,
    GroundReply,
    groundSource,
    makeGround,
    playGround,
    RealStart,
    sameDecisions,
    SearchResult,
    searchKnobs,
    settingOf,
    startsFrom,
} from "../../../src/train/practice";
import { fakeProfile } from "../../helpers/fake-game";

import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";

/**
 * A cart that rolls to a wall and is sent back on touching it (a fall, 5 points lost): it scores by going fast near the
 * wall. How late it can brake follows from its speed and brakes, which the rules only guess.
 */
const TICK: number = 50;
const ACTIONS: GameAction[] = [
    { id: "go", description: "speed up", keys: ["ArrowUp"] },
    { id: "brake", description: "slow down", keys: ["ArrowDown"] },
];
const SIM: string = `function createSim(raw, random) {
    var x = raw.x, v = raw.v, falls = raw.falls, points = 0;
    return {
        step: function (action, ms) {
            for (var t = 0; t < ms; t += 10) {
                v = Math.max(0, Math.min(20, v + (action.keys[0] === "ArrowUp" ? 8 : -10) * 0.01));
                x += v * 0.01;
                points += v * 0.01;
                if (x >= 100) { x = 0; v = 0; falls++; points -= 60; }
                else if (v === 0 && x > 60) { x = 0; }
            }
        },
        raw: function () { return { x: x, v: v, falls: falls }; },
        score: function () { return points; },
    };
}`;
const EXTRACTOR: string = "function extract(raw, memory) { memory.n = (memory.n || 0) + 1; return { left: 100 - raw.x, speed: raw.v, falls: raw.falls }; }";
const rules: (brakeFrom: number) => string = (brakeFrom: number): string => `function teach(state) { var KNOBS = { brakeFrom: ${brakeFrom} }; return state.left < KNOBS.brakeFrom ? "brake" : "go"; }`;
const profileOf: (brakeFrom: number) => Profile = (brakeFrom: number): Profile => ({ ...fakeProfile(), extractor: EXTRACTOR, teacher: rules(brakeFrom), actions: ACTIONS, tickMs: TICK, setbackWhen: "raw.falls" });

/** A game played by the real thing: here the same cart, or another one (`sim`). */
function gameOf(profile: Profile, ticks: number, sim: string = SIM): GameFrame[] {
    const ground: PracticeGround = new PracticeGround({ sim, extractor: `(function () { return function (raw) { return raw; }; })()`, teacher: "function (state) { return 'go'; }" }, ACTIONS, 0);
    const frames: GameFrame[] = [{ gameMs: 0, raw: { x: 0, v: 0, falls: 0 }, score: 0 }];
    for (let t: number = 0; t < ticks; t++) {
        const at: GameFrame = frames[t];
        const raw: { x: number } = at.raw as { x: number };
        at.choice = 100 - raw.x < readKnobs(profile.teacher ?? "").brakeFrom ? "brake" : "go";
        const next: ReturnType<PracticeGround["run"]> = ground.run({ warm: [{ raw: at.raw, nowMs: at.gameMs }], ticks: 1, tickMs: TICK, seed: 1, choices: [at.choice] });
        frames.push({ gameMs: at.gameMs + TICK, raw: next.state, score: at.score + next.gain });
    }
    return frames;
}

function localPool(setting: ReturnType<typeof settingOf>): GroundPool {
    return { size: 2, run: async (job: GroundJob): Promise<GroundReply> => playGround(setting, job), close: async (): Promise<void> => undefined };
}

describe("practice", () => {
    const profile: Profile = profileOf(30);
    const starts: RealStart[] = startsFrom([gameOf(profile, 1200)], TICK, 60);
    const pool: GroundPool = localPool(settingOf(starts, ACTIONS, TICK));

    it("takes starts from the games, each with the decisions and the frames that followed", () => {
        expect(starts.length).toBeGreaterThan(20);
        const s: RealStart = starts[3];
        expect(s.choices).toHaveLength(1000 / TICK);
        // It is played on to where the game's time ends.
        expect(s.leftMs + s.warm[s.warm.length - 1].nowMs).toBe(60_000);
        expect(s.after[s.after.length - 1].nowMs - s.warm[s.warm.length - 1].nowMs).toBe(1000);
    });

    it("takes no start whose frames could not be read", () => {
        const frames: GameFrame[] = gameOf(profile, 200).map((f: GameFrame): GameFrame => ({ ...f, unread: true }));
        expect(startsFrom([frames], TICK, 60)).toEqual([]);
    });

    it("accepts a simulation that comes to what the game came to", async () => {
        const check: GroundCheck = await checkGround(pool, groundSource(profile, SIM), starts, TICK, 4);
        expect(check).toMatchObject({ ok: true, skill: 1 });
        expect(check.fields.map((f: { field: string }): string => f.field)).toEqual(expect.arrayContaining(["left", "speed"]));
        expect(check.gainPerS.sim / check.gainPerS.game).toBeCloseTo(1, 0);
    });

    it("refuses one that moves otherwise, one that scores otherwise and one that fails", async () => {
        const still: GroundCheck = await checkGround(pool, groundSource(profile, SIM.replace("x += v * 0.01;", "x -= v * 0.01;")), starts, TICK, 4);
        expect(still.ok).toBe(false);
        expect(still.skill).toBeLessThan(0.5);
        const generous: GroundCheck = await checkGround(pool, groundSource(profile, SIM.replace("points += v * 0.01;", "points += v;")), starts, TICK, 4);
        expect(generous).toMatchObject({ ok: false, skill: 1 });
        const broken: GroundCheck = await checkGround(pool, groundSource(profile, "function createSim() { return {}; }"), starts, TICK, 4);
        expect(broken.ok).toBe(false);
        expect(broken.error).toMatch(/step/);
    });

    it("tells rules that decide otherwise from the same rules with their numbers named", async () => {
        const plain: Profile = { ...profile, teacher: 'function teach(state) { return state.left < 30 ? "brake" : "go"; }' };
        expect(await sameDecisions(pool, groundSource(plain, SIM), groundSource(profile, SIM), starts, TICK)).toEqual({ same: true });
        expect((await sameDecisions(pool, groundSource(plain, SIM), groundSource(profileOf(80), SIM), starts, TICK)).same).toBe(false);
    });

    it("finds a better number, and changes nothing else in the rules", async () => {
        // At full speed the cart takes 20 m to stop: from 12 it falls, and a little later is a little better, only 20 is much better.
        const late: Profile = profileOf(12);
        const from: RealStart[] = startsFrom([gameOf(late, 1200)], TICK, 60);
        const found: SearchResult<Profile> | undefined = await searchKnobs(late, { pool: localPool(settingOf(from, ACTIONS, TICK)), sim: SIM, starts: from, tickMs: TICK, budgetMs: 1500 });
        expect(found).toBeDefined();
        const to: number = readKnobs(found?.profile.teacher ?? "").brakeFrom;
        expect(to).toBeGreaterThan(15);
        expect(found?.profile.teacher).toBe(rules(to));
        expect(found?.profile.extractor).toBe(EXTRACTOR);
        expect(found?.after).toBeGreaterThan(found?.before ?? Infinity);
        expect(found?.setbacks.after).toBeLessThan(found?.setbacks.before ?? 0);
    }, 15_000);

    it("keeps the old numbers where no others are better, and where there are none", async () => {
        const options: Parameters<typeof searchKnobs>[1] = { pool, sim: "function createSim(raw) { return { step: function () {}, raw: function () { return raw; }, score: function () { return 1; } }; }", starts, tickMs: TICK, budgetMs: 300 };
        expect(await searchKnobs(profile, options)).toBeUndefined();
        expect(await searchKnobs({ ...profile, teacher: "function teach() { return 'go'; }" }, options)).toBeUndefined();
    });

    it("asks for faster rules where they are too slow to be played in it, and uses none that still are", async () => {
        const teacher: string = "function teach() { var t = 0; for (var i = 0; i < 2e7; i++) { t += i % 7; } return t < 0 ? 'brake' : 'go'; }";
        const workDir: string = mkdtempSync(path.join(tmpdir(), "ibgamer-practice-"));
        const log: string[] = [];
        const prompts: string[] = [];
        const game: GameDefinition = { id: "cart", goal: "Go fast.", perception: { adapter: "custom", read: "window.cart", format: "x, v" }, score: { label: "points" }, budgets: { gameSeconds: 60, episodes: 1 } } as unknown as GameDefinition;
        const made: unknown = await makeGround({
            game,
            profile: { ...profile, teacher },
            games: [gameOf(profile, 600)],
            gameSeconds: 60,
            setbacksPerMin: 0,
            files: [],
            workDir,
            ask: async (p: string): Promise<string> => {
                prompts.push(p);
                return JSON.stringify(prompts.length === 1 ? { sim: SIM, extractor: EXTRACTOR, teacher } : { sim: null, why: "no faster" });
            },
            log: (l: string): number => log.push(l),
        });
        rmSync(workDir, { recursive: true });
        expect(made).toBeUndefined();
        expect(prompts[0]).toMatch(/They take [\d.]+ ms a decision now/);
        expect(prompts[1]).toMatch(/the rules you wrote take [\d.]+ ms a decision/);
        expect(log.join("")).toMatch(/cannot be practised without its page: no faster/);
    }, 30_000);

    it("stops a simulation that never ends", () => {
        const ground: PracticeGround = new PracticeGround({ sim: "function createSim(raw) { return { step: function () { for (;;) {} }, raw: function () { return raw; }, score: function () { return 0; } }; }", extractor: EXTRACTOR, teacher: rules(30) }, ACTIONS, 0);
        const stretch: PracticeStretch = { warm: [{ raw: { x: 0, v: 0, falls: 0 }, nowMs: 0 }], ticks: 1, tickMs: TICK, seed: 1 };
        expect(() => ground.run(stretch)).toThrow();
    }, 10_000);

    it("asks for named numbers only where the rules have none", () => {
        const game: GameDefinition = { id: "cart", name: "Cart", url: "https://cart.test/", goal: "Go fast.", perception: { adapter: "custom", read: "window.cart", format: "x, v" }, score: { label: "points" }, budgets: { gameSeconds: 60, episodes: 1 } } as unknown as GameDefinition;
        expect(groundPrompt({ game, profile, files: [], rewritten: true })).toContain("THE RULES WITH NAMED NUMBERS");
        expect(groundPrompt({ game, profile, files: [], rewritten: false })).not.toContain("THE RULES WITH NAMED NUMBERS");
    });
});
