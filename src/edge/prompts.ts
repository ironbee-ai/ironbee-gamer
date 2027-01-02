/**
 * What the trainer is asked as the game's tester: the edge cases of a game and how each is tried, the scripts that
 * missed written again, what a try's pictures and readings show, whether a finding shows a second time, and where in
 * its picture and its video it is.
 */

import { rawFormat } from "../game/open";
import { GameAction, GameDefinition, Profile } from "../game/types";
import { parseJsonObject, TrainerError } from "../train/claude";
import { MAX_KEYS } from "./drive";
import { EdgeArea, EdgeCase, EdgeFinding, EdgeResult, EdgeShot, EdgeSpot, EdgeTick, EdgeTry, EdgeVerdict, FindingKind, Severity } from "./types";

export const MAX_CASES: number = 40;
/** As many in a match on a server, unless a number is asked for: each try is a match other people are in. */
export const MAX_ONLINE_CASES: number = 12;
export const MAX_CASE_SECONDS: number = 180;
const MIN_TICK_MS: number = 16;
const MAX_TICK_MS: number = 500;
const DEFAULT_AFTER_SECONDS: number = 3;
const MAX_AFTER_SECONDS: number = 30;
/** Rows of a try's readings a prompt shows at most, and how many of them stand around the moment it happened. */
const MAX_ROWS: number = 45;
const ROWS_AROUND: number = 24;
const MAX_SCRIPT_CHARS: number = 12_000;

export interface EdgePlan {
    understood: string;
    /** A page expression read each tick beside the raw input: the game's own numbers the cases need. */
    watch?: string;
    cases: EdgeCase[];
    /** Cases it would try next, by title: over the number asked for. */
    more: string[];
}

export interface PlanPromptInput {
    game: GameDefinition;
    profile?: Profile;
    files: Array<{ path: string; what: string }>;
    /** Pictures of the game played normally. */
    shots: EdgeShot[];
    samples: unknown[];
    /** Cases asked for in this reply, at most. */
    cases: number;
    /** As many as `cases`: the number was asked for by the person. */
    exactly?: boolean;
    /** A later round: what the ones before came to, what they named to try next, and their watch expression. */
    before?: { results: EdgeResult[]; named: string[]; watch?: string };
    maxSeconds: number;
    tickMs: number;
    /** A page has an address to run an expression on; an app has not. */
    page: boolean;
    note?: string;
}

const SCRIPT_RULES: string = `A script is \`function drive(input, memory, info) { … }\`, plain JavaScript in a bare sandbox (no DOM, no console, no window), called once a tick. \`memory\` is an object kept between the ticks of one try. \`input\` is:
  { ms: game time since play began, raw: the raw input, watch: what your watch expression returned, state: the profile's state or null, score: the score reading, rules: { action, keys } — what the game's own rules would do on this tick — or null, happenedAt: the ms at which you said it happened, or null }
It returns null to leave the tick to the game's rules (they play well: let them bring the game to where your case begins), or an object:
  hold: ["ArrowLeft"]      keys held from this tick on (the whole list each tick, ${MAX_KEYS} keys at most, as press; [] lets every key go)
  press: ["KeyR"]          keys pressed and released once, on this tick only
  click: true | {x, y}     one click (fractions of the game's box); pointer: true | {x, y} | false holds or lets go the mouse button
  look: {x, y}             the mouse moved by so many pixels (right and down positive): the turn of a game that locks the mouse
  rules: true              the rules still hold their keys on this tick, beside your press
  shot: "a few words"      take a picture now (use it for the very moment that matters, a handful at most)
  note: "a few words"      kept with the readings, to explain a tick
  happened: "what happened"  the case has happened: say it on the tick you can SEE it in raw or watch — never because the input was sent. If you cannot tell from the readings, add what you need to watch. Say it only for the very thing the case is after: when something else ended it (you meant to hit the rock and left the road), leave happened out and note what it was
  done: true               nothing more to see: the try ends
Drive with the readings: look at where things are and steer to them, a tick at a time. A plan of blind key presses by the clock nearly always misses. Correct for the time an input takes to act.`;

function noteRule(note: string | undefined): string {
    return note ? `\nThe person who asked for this test adds: "${note}". Take it into account first.\n` : "";
}

/** Said when the play is a match on a server: what that changes for the tries, and what is owed to the others in it. */
function onlineRule(game: GameDefinition): string {
    return game.online
        ? `
THIS IS A MATCH ON A SERVER, with other people in it. Its clock runs and waits for nobody: nothing is the same twice, no seed repeats it, a tick may come late, and the connection has a delay. Try what only such a match shows: what this player sees against what the server says (a position pulled back, a hit that does not count, a score or a clock that disagrees), joining in the middle of a match, dying and coming back, the menu while the match goes on, leaving.
The others came to play. Try nothing that spoils it for them or harms the server: no shooting or blocking teammates on purpose, no chat, no names, no flood of messages, no changed or forged network traffic, no cheating with what a player could not know. What needs that is no case here: it belongs to the mode against the computer.
`
        : "";
}

function filesList(files: Array<{ path: string; what: string }>): string {
    return files.map((f: { path: string; what: string }): string => `  - ${f.path}: ${f.what}`).join("\n");
}

export function shotsList(shots: EdgeShot[]): string {
    return shots.map((s: EdgeShot): string => `  - ./${s.file}: at ${(s.gameMs / 1000).toFixed(2)} s, ${s.label}`).join("\n") || "  (none could be taken)";
}

export function planPrompt(input: PlanPromptInput): string {
    const { game, profile } = input;
    return `You are an expert game tester. Work out the edge cases of the game below — from its rules, its code and what it looks like — and write how each is tried. An automated player then tries every one of them in the real game, with pictures.

GAME: ${game.name} — ${game.url}
How it is played: "${game.goal}"
${game.score.label ? `The score counts ${game.score.label}.\n` : ""}${noteRule(input.note)}${onlineRule(game)}
Read these first (in the current directory):
${filesList(input.files)}
Pictures of the game played normally:
${shotsList(input.shots)}

RAW INPUT (\`raw\`): ${rawFormat(game)}
${profile ? `The profile's actions, with their keys: ${JSON.stringify(profile.actions.map((a: GameAction): Record<string, unknown> => ({ id: a.id, description: a.description, ...(a.keys ? { keys: a.keys } : {}), ...(a.click ? { click: a.click } : {}), ...(a.clickOn ? { clickOn: a.clickOn } : {}), ...(a.pointer ? { pointer: a.pointer } : {}), ...(a.look ? { look: a.look } : {}) })))}\n` : ""}${profile?.teacher ? "" : "The game has no rules as code: input.rules is null, and your script plays every tick itself (null holds nothing).\n"}Samples of { raw, state, score } from the normal play: ${JSON.stringify(input.samples).slice(0, 7_000)}

THINK LIKE A TESTER. An edge case is a place where a game is likely to be wrong, or where a player would ask "what if I…?". Cover the areas, and take what this game has:
- rules: every way to lose and to win; each thing that can be hit, hit from another side; two endings at once; scoring at its limits (none at all, the most, a bonus just missed and just earned)
- limits: the edge of the world, turning round and going back, standing still, the top speed, passing something with almost no gap, just touching it, the first and the last moment
- input: opposite keys together, every key at once, a key hammered, one held for good, no input at all
- timing: an input during a fall, a jump, an animation; on the first tick; on the tick the game ends
- flow: pause and go on, pause in the middle of a crash, restart in play and from the end screen, twice in a row
- visual: another window size or shape (a phone's, a very wide one), the camera close to a wall or a big thing, many things on the screen at once, the moment something falls or breaks — where things float, sink into the ground, pass through each other, vanish, are cut off or drawn over
Look for real weaknesses in the code: a clamp that is missing, a flag not reset on restart, a collision tested at the centre only, a thing not drawn at an angle, a key not handled. Prefer a case that may well fail over one that surely works. An idea the code makes impossible (the player asks for it, the game never lets it) is still worth a case when a player would try it: expected then says what the game should do instead.

${SCRIPT_RULES}
Any of the game's keys can be used, not the profile's only. Names are Playwright's: ArrowLeft, Space, Escape, KeyR, Enter, a character…
${input.page ? `
"watch" is ONE page expression, read on every tick beside raw: use it for what raw does not say and your cases need — how close the nearest thing passed, what was hit, whether it is paused, the end screen's text. It is an expression, reads only, changes nothing in the page, and never throws while the game loads. Every script gets the same one.` : "This game is an app: there is no page to read, so leave watch out."}

${input.before
        ? `EARLIER ROUNDS already tried these (do not repeat one that was settled):
${input.before.results.map((r: EdgeResult): string => `  - ${r.title}: ${r.verdict}. ${r.seen.slice(0, 260)}`).join("\n")}
Named to be tried next: ${input.before.named.join("; ") || "nothing"}
Their watch expression, to use again or extend: ${input.before.watch ?? "none"}
Now write the next ones: those named that are still worth a try, and what the results make you suspect (a fault found in one place is often in its like). A game is finished when what is left would only repeat what is known: then give fewer cases, or none.
`
        : ""}${input.exactly
    ? `Give exactly ${input.cases} cases`
    : `You decide how many cases this game has: a small game may have a handful, a rich one dozens. Give at most ${input.cases} in this reply`}, the most telling first, no two alike; every other one worth trying goes in "more" (titles only): it is tried in a next round. Leave "more" empty when nothing worth trying is left. Each try starts from a fresh load, ends at most ${input.maxSeconds} s of game time later, and ticks every ${input.tickMs} ms unless the case names a finer "tickMs" (${MIN_TICK_MS} at least; use a fine one for near misses).

Reply with ONLY a JSON object, no prose, no code fence:
{"understood": "<what the game is and what decides it, two sentences>",${input.page ? ` "watch": "<the page expression, or null>",` : ""}
 "cases": [{"id": "<short-kebab-case>", "title": "<what is tried, a short plain phrase>", "area": "${Object.values(EdgeArea).join(" | ")}", "why": "<why it may go wrong>", "how": "<how it is tried, one sentence>", "expected": "<what a right game does>", "look": "<what the pictures must show, and what would be wrong in them>", "script": "function drive(input, memory, info) { … }", "seconds": <the longest it may take, game seconds>, "afterSeconds": <how long to go on once it happened, default ${DEFAULT_AFTER_SECONDS}; longer to see an end screen>, "tickMs": <optional>, "seed": <optional>, "viewport": <optional {"width", "height"}>, "afterOver": <optional true: goes on past the end of the game>}],
 "more": ["<title>", …]}`;
}

function finite(value: unknown, min: number, max: number): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : undefined;
}

function text(value: unknown, max: number = 600): string {
    return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function oneOf<T extends string>(values: T[], value: unknown): T | undefined {
    return values.find((v: T): boolean => v === value);
}

/** The plan in a reply: cases without a script or a title are left out, ids made unique and fit for a folder's name. */
export function planOf(reply: string, input: { cases: number; maxSeconds: number; taken?: string[]; noneIsFine?: boolean }): EdgePlan {
    const raw: Record<string, unknown> = parseJsonObject(reply);
    const cases: EdgeCase[] = [];
    const ids: Set<string> = new Set(input.taken ?? []);
    const more: string[] = Array.isArray(raw.more) ? raw.more.map((m: unknown): string => text(m, 200)).filter(Boolean) : [];
    for (const item of Array.isArray(raw.cases) ? (raw.cases as Array<Record<string, unknown> | null>) : []) {
        const title: string = text(item?.title, 160);
        const script: string = typeof item?.script === "string" ? item.script.trim() : "";
        if (!item || !title || !script || script.length > MAX_SCRIPT_CHARS) {
            continue;
        }
        if (cases.length >= input.cases) {
            more.unshift(title);
            continue;
        }
        const base: string = (text(item.id, 50) || title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "case";
        let id: string = base;
        for (let n: number = 2; ids.has(id); n++) {
            id = `${base}-${n}`;
        }
        ids.add(id);
        const v: { width?: unknown; height?: unknown } | undefined = item.viewport && typeof item.viewport === "object" ? (item.viewport as { width?: unknown; height?: unknown }) : undefined;
        const width: number | undefined = finite(v?.width, 200, 3_840);
        const height: number | undefined = finite(v?.height, 200, 2_160);
        const tickMs: number | undefined = finite(item.tickMs, MIN_TICK_MS, MAX_TICK_MS);
        const seed: number | undefined = finite(item.seed, 0, 2_147_483_646);
        cases.push({
            id,
            title,
            area: oneOf(Object.values(EdgeArea), item.area) ?? EdgeArea.RULES,
            why: text(item.why),
            how: text(item.how),
            expected: text(item.expected),
            look: text(item.look),
            script,
            seconds: finite(item.seconds, 1, input.maxSeconds) ?? input.maxSeconds,
            afterSeconds: finite(item.afterSeconds, 0, MAX_AFTER_SECONDS) ?? DEFAULT_AFTER_SECONDS,
            ...(tickMs !== undefined ? { tickMs: Math.round(tickMs) } : {}),
            ...(seed !== undefined ? { seed: Math.floor(seed) } : {}),
            ...(width !== undefined && height !== undefined ? { viewport: { width: Math.round(width), height: Math.round(height) } } : {}),
            ...(item.afterOver === true ? { afterOver: true } : {}),
        });
    }
    if (cases.length === 0 && !(input.noneIsFine && Array.isArray(raw.cases))) {
        throw new TrainerError("the reply holds no edge case with a title and a script");
    }
    const watch: string = typeof raw.watch === "string" ? raw.watch.trim().replace(/;+$/, "") : "";
    return { understood: text(raw.understood, 800), ...(watch ? { watch } : {}), cases, more };
}

/** The readings of a try worth showing: all of a short one, else the moment it happened (or its end) closely and the rest thinly. */
export function thinTicks(ticks: EdgeTick[], happenedAtMs: number | undefined): EdgeTick[] {
    if (ticks.length <= MAX_ROWS) {
        return ticks;
    }
    const at: number = happenedAtMs === undefined ? ticks.length - 1 : Math.max(0, ticks.findIndex((t: EdgeTick): boolean => t.ms >= happenedAtMs));
    const from: number = Math.max(0, Math.min(ticks.length - ROWS_AROUND, at - Math.floor(ROWS_AROUND / 2)));
    const kept: Set<number> = new Set(Array.from({ length: ROWS_AROUND }, (_: unknown, i: number): number => from + i));
    const thin: number = MAX_ROWS - ROWS_AROUND;
    for (let i: number = 0; i < thin; i++) {
        kept.add(Math.round((i * (ticks.length - 1)) / (thin - 1)));
    }
    return ticks.filter((_: EdgeTick, i: number): boolean => kept.has(i));
}

function readings(t: EdgeTry): string {
    return thinTicks(t.ticks, t.happenedAtMs).map((row: EdgeTick): string => JSON.stringify(row)).join("\n");
}

function outcome(t: EdgeTry): string {
    return [
        t.happenedAtMs !== undefined ? `The script said it happened at ${(t.happenedAtMs / 1000).toFixed(2)} s: "${t.happened}".` : "The script never said it happened.",
        `The try ran ${(t.gameMs / 1000).toFixed(1)} s of game time; the game ${t.over ? "said it was over" : "was not over"}.`,
        ...(t.stillMs !== undefined ? [`The game's readings stood still for ${(t.stillMs / 1000).toFixed(1)} s in a row.`] : []),
        ...(t.pageErrors.length ? [`The page's own code threw: ${t.pageErrors.join(" | ")}`] : []),
        ...(t.error ? [`The try was cut short: ${t.error}`] : []),
    ].join("\n");
}

/** The scripts that did not work, with what they did, to be written again. */
export function repairPrompt(plan: EdgePlan, broken: Array<{ edge: EdgeCase; problem: string; tried?: EdgeTry }>, watchProblem: string | undefined, format: string): string {
    return `You are testing a game and wrote scripts that bring it to its edge cases. Some did not get there. Read what each did, find out why, and write it again.

The game, as you took it to be: ${plan.understood}
RAW INPUT (\`raw\`): ${format}
The page's code is still in ./scripts/ (when the game is a page): look up what you need.
Your watch expression: ${plan.watch ?? "none"}${watchProblem ? `\nIT FAILED: ${watchProblem}. Give a corrected one in "watch".` : ""}

${SCRIPT_RULES}

${broken
        .map(
            (b: { edge: EdgeCase; problem: string; tried?: EdgeTry }): string => `=== ${b.edge.id}: ${b.edge.title}
How: ${b.edge.how}
What went wrong: ${b.problem}
The script:
${b.edge.script}
${b.tried ? `${outcome(b.tried)}\nIts readings (ms, keys held, facts, score), thinned:\n${readings(b.tried)}` : ""}`
        )
        .join("\n\n")}

If the readings and the code show that the game never lets a case happen, do not force it: say why in "impossible".
Reply with ONLY a JSON object: {${watchProblem ? '"watch": "<the corrected page expression>", ' : ""}"cases": [{"id": "<as above>", "script": "function drive(input, memory, info) { … }", "seconds": <optional>, "impossible": "<optional: why the game never lets it happen>"}]}`;
}

export interface Repair {
    watch?: string;
    cases: Map<string, { script?: string; seconds?: number; impossible?: string }>;
}

export function repairOf(reply: string, maxSeconds: number): Repair {
    const raw: Record<string, unknown> = parseJsonObject(reply);
    const cases: Repair["cases"] = new Map();
    for (const item of Array.isArray(raw.cases) ? (raw.cases as Array<Record<string, unknown> | null>) : []) {
        if (typeof item?.id !== "string") {
            continue;
        }
        const script: string = typeof item.script === "string" && item.script.length <= MAX_SCRIPT_CHARS ? item.script.trim() : "";
        const seconds: number | undefined = finite(item.seconds, 1, maxSeconds);
        const impossible: string = text(item.impossible);
        cases.set(item.id, { ...(script ? { script } : {}), ...(seconds !== undefined ? { seconds } : {}), ...(impossible ? { impossible } : {}) });
    }
    const watch: string = typeof raw.watch === "string" ? raw.watch.trim().replace(/;+$/, "") : "";
    return { ...(watch ? { watch } : {}), cases };
}

const PICTURE_RULES: string = `LOOK AT EVERY PICTURE as a tester does, whatever the case is about, and compare it with the normal ones:
- things missing that should be there, or there twice; a part of a character, a vehicle or the scenery not drawn; a hole in the ground or the sky; a black, white or empty area
- things out of place: floating, sunk into the ground, passing through each other, at a wrong angle or size, a limb bent as none bends
- text or a panel cut off, overlapping another, unreadable against what is behind it, out of the window
- flicker, torn or smeared surfaces, shadows that belong to nothing, a camera inside an object
Report what you can point at in a named picture. A style you would have chosen otherwise, a still that caught motion blur, or the ordinary roughness of the normal pictures is not a finding. Look at the game's address too: where it asks for a lower quality or resolution (a scale, a quality setting), coarse or stepped edges come from that and are not the game's fault. When you are not sure that it is wrong, say so in "seen" and leave it out of the findings.`;

export interface JudgePromptInput {
    game: GameDefinition;
    understood: string;
    edge: Pick<EdgeCase, "title" | "how" | "expected" | "look" | "viewport">;
    tried: EdgeTry;
    /** Pictures of the game played normally (none: these are the normal play's own). */
    normal: EdgeShot[];
    impossible?: string;
    note?: string;
    /** Faults of low severity are reported too. */
    low?: boolean;
}

/** Told when faults of low severity are not wanted. What the reply still gives as low is left out by the tester. */
const LOW_LEFT_OUT: string = `

SMALL FAULTS ARE NOT WANTED. A fault of low severity (a detail most players would never notice, or that costs them nothing) is no finding here, and "seen" does not speak of it: when it is all that is wrong, the verdict is "ok". Do not call a small fault medium to report it.`;

export function judgePrompt(input: JudgePromptInput): string {
    const { edge, tried } = input;
    return `You are an expert game tester. An edge case of the game "${input.game.name}" (${input.game.url}) was tried by an automated player; judge what happened, from the pictures and the readings.

The game: ${input.understood || input.game.goal}
How it is played: "${input.game.goal}"
${noteRule(input.note)}${input.game.online ? "It is a match on a server with other people in it, its clock running: the normal play was another match, and what the others do differs each time. Readings that come late are the automated player's.\n" : ""}
THE CASE: ${edge.title}
How it was tried: ${edge.how}
A right game: ${edge.expected}
What the pictures must show: ${edge.look}${edge.viewport ? `\nThe window was ${edge.viewport.width} x ${edge.viewport.height} pixels.` : ""}${input.impossible ? `\nThe script's author holds that the game never lets it happen: ${input.impossible}` : ""}

WHAT HAPPENED
${outcome(tried)}
Pictures of the try — Read each one:
${shotsList(tried.shots)}
${input.normal.length ? `The game played normally, to compare with — Read two at least:\n${shotsList(input.normal)}\n` : ""}Readings (game ms, keys held, other input, facts the page gave, score), thinned:
${readings(tried)}

${PICTURE_RULES}

Then judge the case itself: did it really happen (trust the readings and the pictures over what the script said), and did the game do what it should? A finding is a fault of the GAME: not of the script, of the automated player, or of a case that was not reached. The game's readings standing still is right while it is paused or over. Do not invent: every finding rests on a picture or a reading you can name.${input.low ? "" : LOW_LEFT_OUT}

Reply with ONLY a JSON object, no prose:
{"verdict": "ok" (it happened, all is right) | "bug" (there are findings) | "impossible" (the game does not let it happen, and that is right) | "missed" (it did not happen in this try) | "unclear" (it happened, and it cannot be told whether it is right),
 "seen": "<what was seen, one to three plain sentences, with the numbers that matter>",
 "findings": [{"kind": "${Object.values(FindingKind).join(" | ")}", "severity": "${Object.values(Severity).join(" | ")}", "what": "<what is wrong, one or two plain sentences>", "expected": "<what should be there instead>", "shot": "<the picture that shows it, by its path above, or null>"}]}`;
}

export interface Judgement {
    verdict: EdgeVerdict;
    seen: string;
    findings: EdgeFinding[];
}

/** A judgement's reply: findings make it a bug and a bug has findings; a picture named that was not taken is dropped. */
export function judgementOf(reply: string, shots: EdgeShot[]): Judgement {
    const raw: Record<string, unknown> = parseJsonObject(reply);
    const findings: EdgeFinding[] = [];
    for (const item of Array.isArray(raw.findings) ? (raw.findings as Array<Record<string, unknown> | null>) : []) {
        const what: string = text(item?.what);
        if (!item || !what) {
            continue;
        }
        const named: string = text(item.shot, 300).replace(/^\.\//, "");
        const shot: string | undefined = shots.find((s: EdgeShot): boolean => named !== "" && (s.file === named || s.file.endsWith(`/${named}`)))?.file;
        findings.push({
            kind: oneOf(Object.values(FindingKind), item.kind) ?? FindingKind.BEHAVIOUR,
            severity: oneOf(Object.values(Severity), item.severity) ?? Severity.MEDIUM,
            what,
            expected: text(item.expected),
            ...(shot ? { shot } : {}),
        });
    }
    const said: EdgeVerdict = oneOf([EdgeVerdict.OK, EdgeVerdict.BUG, EdgeVerdict.IMPOSSIBLE, EdgeVerdict.MISSED, EdgeVerdict.UNCLEAR], raw.verdict) ?? EdgeVerdict.UNCLEAR;
    const verdict: EdgeVerdict = findings.length ? EdgeVerdict.BUG : said === EdgeVerdict.BUG ? EdgeVerdict.UNCLEAR : said;
    return { verdict, seen: text(raw.seen, 1_000), findings };
}

/** A picture as handed to the trainer to find a fault in: its path in the run's folder, its size in pixels. */
export interface LookedAt {
    file: string;
    width: number;
    height: number;
    /** What it is: its label, the second of the video. */
    says: string;
}

/** Where a fault is: in the picture that shows it best, and in the frame of its video. */
export function spotPrompt(game: GameDefinition, title: string, finding: EdgeFinding, pictures: LookedAt[], frames: LookedAt[]): string {
    const list: (of: LookedAt[]) => string = (of: LookedAt[]): string => of.map((p: LookedAt): string => `  ./${p.file} (${p.width} x ${p.height} pixels): ${p.says}`).join("\n");
    return `You are an expert game tester. In the game "${game.name}" you tried "${title}" and found a fault. Someone who has not read a word about it will look at one picture${frames.length ? " and a video" : ""} of it: show them where to look.

THE FAULT: ${finding.what}
What should be there: ${finding.expected}

Pictures of the try${finding.shot ? ", the first the one named for it" : ""} — Read each one:
${list(pictures)}
${frames.length ? `\nFrames of the video, filmed on ${finding.clip?.later ? "a later try of the same case (things may stand elsewhere)" : "the same try"} — Read each one:\n${list(frames)}\n` : ""}
1. The picture in which the fault is plainest to the eye.
2. The place of the fault in it, as [left, top, right, bottom] in that picture's own pixels: tight around what is wrong and no more. An arm inside a car: the arm where it goes in, not the whole car. Something missing or cut off: the empty place where it should be. Text over text: both where they meet. A whole window laid out wrong: the part that shows it best. null only when nothing in the picture shows it (a key that does nothing).
${frames.length ? "3. The frame in which the fault is plainest (for one that is a moment, the frame it happens in), and its place in that frame the same way. null for both when no frame shows it.\n" : ""}Look at the edges of what you name once more before you answer: each side of the place is drawn on the picture as a line.

Reply with ONLY a JSON object, no prose:
{"label": "<what to see there, two to six plain words with no full stop, such as: Arm goes into the car>", "picture": "<its path above>", "inPicture": [left, top, right, bottom] | null${frames.length ? ', "frame": "<its path above>" | null, "inFrame": [left, top, right, bottom] | null' : ""}}`;
}

/** A place as answered, in parts of the picture; nothing for one that is no place in it. */
function boxOf(value: unknown, size: LookedAt): EdgeSpot["box"] {
    if (!Array.isArray(value) || value.length !== 4 || !value.every((n: unknown): boolean => typeof n === "number" && Number.isFinite(n))) {
        return undefined;
    }
    const [left, top, right, bottom] = value as number[];
    const part: (n: number, of: number) => number = (n: number, of: number): number => Math.round(Math.min(1, Math.max(0, n / of)) * 10_000) / 10_000;
    const x: number = part(Math.min(left, right), size.width);
    const y: number = part(Math.min(top, bottom), size.height);
    const width: number = Math.round((part(Math.max(left, right), size.width) - x) * 10_000) / 10_000;
    const height: number = Math.round((part(Math.max(top, bottom), size.height) - y) * 10_000) / 10_000;
    return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

/** What the trainer answered: which of the pictures and frames, by their place in the lists, and the fault's in each. */
export function spotOf(reply: string, pictures: LookedAt[], frames: LookedAt[]): { picture?: { index: number; spot: EdgeSpot }; frame?: { index: number; spot: EdgeSpot } } {
    const raw: Record<string, unknown> = parseJsonObject(reply);
    const label: string = text(raw.label, 60).replace(/[.\s]+$/, "");
    const named: (value: unknown, of: LookedAt[], box: unknown) => { index: number; spot: EdgeSpot } | undefined = (value: unknown, of: LookedAt[], box: unknown): { index: number; spot: EdgeSpot } | undefined => {
        const file: string = text(value, 300).replace(/^\.\//, "");
        const index: number = file ? of.findIndex((p: LookedAt): boolean => p.file === file || p.file.endsWith(`/${file}`)) : -1;
        if (index === -1 || !label) {
            return undefined;
        }
        const place: EdgeSpot["box"] = boxOf(box, of[index]);
        return { index, spot: { label, ...(place ? { box: place } : {}) } };
    };
    const picture: { index: number; spot: EdgeSpot } | undefined = named(raw.picture, pictures, raw.inPicture);
    const frame: { index: number; spot: EdgeSpot } | undefined = named(raw.frame, frames, raw.inFrame);
    return { ...(picture ? { picture } : {}), ...(frame ? { frame } : {}) };
}

export function againPrompt(game: GameDefinition, title: string, findings: EdgeFinding[], first: EdgeShot[], tried: EdgeTry): string {
    return `You are an expert game tester. In the game "${game.name}" you tried "${title}" and found the faults below. It was tried once more, from a fresh load, to see whether each shows again.

Found the first time:
${findings.map((f: EdgeFinding, i: number): string => `  ${i + 1}. [${f.kind}] ${f.what}${f.shot ? ` (./${f.shot})` : ""}`).join("\n")}
Pictures of the first try:
${shotsList(first)}

THE SECOND TRY
${outcome(tried)}
Pictures — Read each one:
${shotsList(tried.shots)}
Readings, thinned:
${readings(tried)}

For each fault, in the same order: does the second try show it too? Say true only where you can see it in a picture or a reading of the second try.
Reply with ONLY a JSON object: {"again": [true | false, …]}`;
}

export function againOf(reply: string, count: number): Array<boolean | undefined> {
    const again: unknown = parseJsonObject(reply).again;
    return Array.from({ length: count }, (_: unknown, i: number): boolean | undefined => (Array.isArray(again) && typeof again[i] === "boolean" ? (again[i] as boolean) : undefined));
}
