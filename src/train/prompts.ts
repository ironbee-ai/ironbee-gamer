/**
 * What the trainer is asked. Two prompts, both from the research that made
 * the built-in profiles (research/KNOW-HOW.md):
 *
 * - SETUP, once per new game: here is what the page draws (a raw sample,
 *   sprite crops, a screenshot) — write the first extractor and the actions.
 * - TUNE, every iteration: here is how the best profile played (scores, the
 *   last decisions before each end, end screens, failure windows, things seen
 *   for the first time) — write a better one, and regression tests that pin
 *   the fix down.
 *
 * The division of labor is stated in both: the state carries features, the
 * engine makes every decision. Fields that carry the answer are stripped
 * before the engine sees a state, and the tuner is told how many were.
 */

import { androidPackageOf } from "../devtools/protocol";
import { MIN_PAUSED_TICK_MS, pausedTickMs } from "../game/configs";
import { rawFormat } from "../game/open";
import { GameDefinition, Perception, PlanConfig, Profile, RegressionTest } from "../game/types";
import { EpisodeResult } from "../play/player";
import { CALL_TIMEOUT_MS } from "../play/sandbox";

/** What a teacher aims to take a call: a tenth of its limit, since a machine busy fine-tuning runs a search slower. */
const TEACHER_TARGET_MS: number = Math.round(CALL_TIMEOUT_MS / 10);

/** A teacher's time, in every prompt that asks for one: a single call past the sandbox's limit fails, as a throw does. */
export const TEACHER_TIME: string = `It has ${CALL_TIMEOUT_MS} ms a call — a call that takes longer fails, as a throw does — so aim for ${TEACHER_TARGET_MS} ms or less.`;

/** A frame the extractor makes no state of, in every prompt that asks for a teacher: never given to it, not its failure. */
export const NO_STATE_FRAMES: string =
    'A frame the extractor makes no state of (the page could not be read, or extract threw) is never given to it: that state is only { "extractorError": "<why>" }, nothing is decided on it (the last decision stands) and it counts as an extractor error, not as the teacher failing.';

/** Training for real-time play: the clock is never paused, and a decision acts `minMs`–`maxMs` after its frame. */
export interface RealtimeTraining {
    minMs: number;
    maxMs: number;
    /**
     * Real time simulated on the paused clock: the player decides every max(tickMs, lag) of game time,
     * whatever decideOn says (no "change", no maxHoldMs).
     */
    simulated?: boolean;
    /** Simulated over a range: each seed is played at each of these lags (ms), and a version is measured over them all. */
    points?: number[];
    /** Live, as the game is played live: each seed played this many times for real, the inputs held to `minMs`. */
    live?: { gamesPerSeed: number };
    /** Plan mode: one request decides the next moments (the engine is slower than the game). */
    plan?: PlanConfig;
}

/** What the extractor must do in plan mode: predict each moment of the plan. */
function planRule(plan: PlanConfig): string {
    return (
        ` PLAN MODE: the engine is too slow to decide every moment, so one request decides a plan — an action for each of the next ${plan.slots} moments, ${plan.slotMs} ms apart — while the game runs on. ` +
        `\`info.slots\` lists, for each moment, how many ms after this frame its action takes effect (info.slots[0] is info.lagMs); \`info.pending\` lists the inputs earlier plans scheduled that have not taken effect yet, as {inMs, action}: apply them before predicting: each moment shows the game as those inputs will have left it. ` +
        `\`info.nowMs\` is the game time of this frame: frames are NOT evenly spaced now, so measure speeds per millisecond between frames, never per frame. ` +
        `When info.slots is given, return beside the present state a field \`slots\`: one object per moment, each with exactly the fields of the present state, describing the game as it will be at that moment given the pending inputs and no other new input. ` +
        `The rules decide each moment from its own object — teach(slot) is called once per moment — and a plan plays at most one change: its first moment whose action changes something (a click, keys going down or up) and, when that pressed keys, their release back to what was held; the next plan, told of those inputs as pending, decides the rest. ` +
        `So a moment's object must say whether acting AT THAT MOMENT is right. Without info.slots (the clock paused), return the present state only; the same rules must play it. ` +
        `In the evidence, a tick with \`plan\` is a request (its frame's state and the plan answered for it, one action per moment) and a tick with \`planned: true\` is an input a plan played at its moment — askWhen is not used in plan mode.`
    );
}

/** What the extractor must do when the game does not wait: the world the action meets, not the one it was read in. */
function realtimeRule(realtime: RealtimeTraining): string {
    // Simulated, a decision lands exactly the engine's time after its frame: no step on top.
    const late: string = realtime.simulated ? "the engine's time" : "the engine's time plus the step that lands the input";
    return (
        `REAL TIME: these games run with the clock never paused, as a person plays them — the game does not wait for a decision. ` +
        (realtime.live
            ? `These games are played live, for real, as the game is played live: each seed ${realtime.live.gamesPerSeed} times, ${realtime.maxMs > realtime.minMs ? `each game's inputs held to land no sooner than its own floor, from ${realtime.minMs} to ${realtime.maxMs} ms after their frame (as a slower engine, or a busy machine, lands them)` : `every input landing no sooner than ${realtime.minMs} ms after its frame`} — and later when a decision takes longer, so the lag varies a little from decision to decision (every game's lagMs is its median). A version is measured over all of them: a seed lost in some of its games and won in others is a timing the state gets wrong — what the frame shows a few milliseconds earlier or later must lead to the same decision. `
            : realtime.points
                ? `A decision made on a frame takes effect ${realtime.minMs}–${realtime.maxMs} ms later (${late}), and the game has moved on by then. Each seed is played once at each of ${realtime.points.join(", ")} ms (every game's lagMs says which), and a version is measured over all of them: live, the lag is wherever the engine's time puts it in that range, so a version must play every seed well at every one of these lags — a seed lost at one lag and won at another is a timing the state gets wrong. `
                : realtime.maxMs > realtime.minMs
                    ? `A decision made on a frame takes effect ${realtime.minMs}–${realtime.maxMs} ms later (${late}) — a different lag in every game, drifting within one as the engine slows down and speeds up — and the game has moved on by then; `
                    : `A decision made on a frame takes effect about ${realtime.minMs} ms later (${late}), and the game has moved on by then; `) +
        `\`info.lagMs\` gives the extractor the current lag on every frame — never assume one. Compute every time-critical feature — distances, how soon things happen, angles, where moving things are — ` +
        `as of now + info.lagMs, from the speeds you measure (memory keeps earlier frames). With lagMs 0 the state must be exactly what the frame shows, so the same rules serve a player that pauses the game.` +
        (realtime.plan ? planRule(realtime.plan) : "")
    );
}

export interface SetupPromptInput {
    game: GameDefinition;
    /** Ask for the rules as code too (`teach(state)`): the rules decide while training, a small model learns them. */
    withTeacher?: boolean;
    /** The games are played in real time. */
    realtime?: RealtimeTraining;
    /** Files in the work directory the trainer may Read, with what each is. */
    files: Array<{ path: string; what: string }>;
    /** Notes from the person training the game (userNoteRule). */
    userNote?: string;
}

/** The most a training's notes may hold: they go into every prompt of it. */
export const MAX_USER_NOTE_CHARS: number = 2000;

/**
 * Notes from the person training the game — what they saw it do, or want it to do — for the trainer to act on. They cannot
 * change how a version is judged (it is kept only when it scores higher) nor the division of labor.
 */
/**
 * What the score is to the trainer. A score expression reads the game itself, out of the trainer's sight. A score from
 * the state (`fromState`: every Android game, a game no expression reads) is the extractor's own `score` and `over`: a
 * state that never says over plays out its whole budget, and a score it never counts measures nothing (Hopper's first
 * trained version on Android, 2026-10-21: told the score was "measured from the game's own state", it reported neither,
 * and played 0 in every game while the game itself counted).
 */
export function scoreRule(game: GameDefinition): string {
    if (!game.score.fromState || game.score.expression) {
        return `SCORE: ${game.score.label} (measured from the game's own state; you never see that reading as a state field).`;
    }
    return (
        `SCORE: ${game.score.label} — measured from YOUR state, nothing else reads the game: the extractor must report \`score\` (a number: ` +
        `${game.score.label}, read off what the screen shows — its digits — or counted in memory as it happens) and \`over\` (true once the ` +
        "game has ended: its game-over screen, the player gone). A state that never says over plays out the whole budget as if it never lost, and a " +
        "score that never moves measures nothing: every version would tie at 0 and none could be kept. Keep score and over out of the rules (teacher, " +
        "instructions): they are the measure, not something to act on."
    );
}

function userNoteRule(note: string | undefined): string {
    const text: string | undefined = note?.trim();
    if (!text) {
        return "";
    }
    return (
        `NOTES FROM THE PERSON TRAINING THIS GAME — what they saw it do, or want it to do; act on them in this version:\n<<<\n${text.slice(0, MAX_USER_NOTE_CHARS)}\n>>>\n` +
        "A version is still kept only when it scores higher (and plays no worse with the clock paused when trained for real time) and passes the regression tests: " +
        "follow the notes as far as the evidence allows, and say in \"changes\" which of them this version follows — and which not, where the scores show they cost points. " +
        "They never change the division of labor: the state carries features, never the answer.\n\n"
    );
}

/** The mouse of a game that locks it (a first-person view), as an action. */
const LOOK_RULE: string =
    `An action with "look": {"x", "y"} moves the mouse by that much at every decision it is in force (pixels, right and down positive, at most 2000), ` +
    `beside its keys and clicks: how a game that locks the mouse (requestPointerLock: a first- or third-person view) is turned, and the only way: a point or a swipe does not aim there. ` +
    `Each of x and y is a number, or the name of a state field that holds one: have the extractor work out how many pixels the mouse has to move to face a thing ` +
    `(the angle to it over the game's own turn per pixel: its sensitivity, in its code, or measured from the view's angle before and after a turn), ` +
    `so one action ("aim at the nearest enemy") turns by what the state says. While the mouse is locked, "click": true and "pointer": true fire where the game already looks.`;

/**
 * How a page's own buttons are clicked, and what a click's point is measured on: read off a screenshot of the whole page, a
 * point meant for a button beside the canvas landed on the canvas.
 */
function pageButtonRule(game: GameDefinition): string {
    if (game.android) {
        return "";
    }
    return (
        ` Points are fractions of the game's own element (\`${game.clickTarget ?? "canvas"}\`, the first the page has), NOT of a screenshot, which shows the whole page around it.` +
        ` A button that is a page element (go on, play again, close, a choice in a menu) is clicked by an action with "clickOn": a selector that finds it, by its text for one — "clickOn": "button:has-text(\\"Continue\\")" —; it clicks once when decided, and does nothing while the element is not shown.` +
        ` Where such a page stops the game before its time is over (a win that can be played on from, a level's end, a message), give the player the way on.`
    );
}

/**
 * What a decision's length does to control: with keys down for a whole tick, the smallest correction there is grows with it,
 * and one judged by where things are now, not where they will be, comes too late.
 */
const FINE_CONTROL: string =
    "What an action holds, it holds for the whole tick, so the tick is also the smallest correction the player can make: where a key steers something (a position, an angle, a speed), choose a tick in which it moves that by no more than the smallest error worth correcting. " +
    "Things go on moving after the key is let go: decide on where they WILL be once this action has worn off (their speed and turning included), not on where they are, and leave a band around the target in which nothing is held — or the player steers past its target, back again, and never settles.";

/**
 * What a setback is, for whoever writes `setbackWhen`: told in general, since only the game's own data says what it is in a
 * game. A game that goes on after a mistake never ends by one, so its end shows none of them.
 */
const SETBACK_RULE: string =
    "A SETBACK is something that goes wrong for the player while the game goes on: whatever this game takes from the player, or stops them with, without ending (being knocked down, losing one of several tries, being hit, being put back, running into something that should be avoided). " +
    '"setbackWhen" is a JavaScript expression over `state` (what extract returns) and `raw` (the raw input) that finds them: true while one is happening, or a number that goes up by one with each (a count the game keeps, or a stock that goes down, negated). ' +
    "Use what the game itself says of it (a field, a count, a mode the player is put into) rather than a guess from speeds or scores; it must not be true of what is part of playing well. It names no action, changes no decision, and must stand a missing field. " +
    'Where every mistake ends the game, it is "false".';

/** Asked before training a version that says nothing of its game's setbacks (made before they were watched for). */
export function setbackPrompt(game: GameDefinition, profile: Profile, files: Array<{ path: string; what: string }>): string {
    return `An automated player is being trained on a game. Training learns from the moments things went wrong; the game's end it sees, but not what goes wrong while the game goes on. Write the expression that finds those moments.

GAME: ${game.goal}
RAW INPUT FORMAT (\`raw\`): ${rawFormat(game)}
THE STATE is what this function returns:
${profile.extractor}

FILES you may Read (in the current directory):
${files.map((f: { path: string; what: string }): string => `  - ${f.path}: ${f.what}`).join("\n")}

${SETBACK_RULE}

Reply with ONLY a JSON object, no prose, no code fence:
{"setbackWhen": "<expression>", "why": "<what it finds, one sentence>"}`;
}

export function setupPrompt(input: SetupPromptInput): string {
    const { game } = input;
    const perception: string =
        game.perception.adapter === Perception.CANVAS2D
            ? "Every frame, a generic recorder hooked into the page's 2D canvas API gives the list of what was drawn"
            : game.perception.adapter === Perception.PHASER && !game.perception.read
                ? "Every step, a generic Phaser engine adapter gives a dump of what the engine holds (it knows nothing about this game)"
                : game.perception.adapter === Perception.PIXI && !game.perception.read
                    ? "Every step, a generic PixiJS adapter gives a dump of the display tree the game renders (it knows nothing about this game)"
                    : game.perception.adapter === Perception.COCOS && !game.perception.read
                        ? "Every step, a generic Cocos engine adapter gives a dump of the scene the game runs (it knows nothing about this game)"
                        : game.perception.adapter === Perception.THREE && !game.perception.read
                            ? "Every step, a generic Three.js adapter gives a dump of the 3D scene the game draws — the objects nearest its camera, " +
                              "in world units and where each shows on the canvas — and the page's text over the game (it knows nothing about this game). " +
                              "Find the player's object by its name, its group, its looks, or as the one a chasing camera keeps in the same place on the " +
                              "canvas; work out speeds and headings from the positions of earlier frames (memory)"
                            : game.perception.adapter === Perception.PIXELS
                                ? "Every step, the game's canvas is read as a small colour grid (nothing on this page says what is drawn). Find things by " +
                                  "their colours, as the screenshots show them: the cells of a colour and their bounding boxes, a colour's centre or lowest " +
                                  "row. Keep the state small — positions, distances, counts, never the grid itself"
                                : game.perception.adapter === Perception.UNITY
                                    ? "Every step, a generic Unity reader in the game's process gives the game's own objects — its scripts' live " +
                                      "instances, where each is in the world and their plain fields (it knows nothing about this game). Find the player, " +
                                      "the obstacles and the score among them by their classes, names and fields; a field that is the answer (a " +
                                      "recommended move) must not be passed on"
                                    : "Every step, the game's own reader gives its raw input (the game's state as its code keeps it)";
    return `You are setting up a fast game-playing loop for ${androidPackageOf(game.url) !== undefined ? "an Android game" : "a browser game"} you have never seen the code of.

GOAL (the game's instructions, from the player): "${game.goal}"
${scoreRule(game)}

${perception}. Its format: ${rawFormat(game)}

Files for you to Read (in the current directory):
${input.files.map((f: { path: string; what: string }): string => `  - ${f.path}: ${f.what}`).join("\n")}
Look at the screenshot and the samples to learn what each thing is.

The decision engine is fast (a few hundred ms) but text-only, and weak at spatial reasoning over raw coordinates and at arithmetic: it does best choosing from a few options, following rules written as simple comparisons of named fields. So give it decision-ready FEATURES: distances, how soon things happen, what is possible now, the predicted outcome of each action, progress, whether the game is over.

DIVISION OF LABOR (strict): the state carries features, never the answer. No field may name or recommend an action (fields like recommended/advice/bestAction/nextAction/should…, or any field whose value is an action id, are stripped before the engine sees the state). The rules that map features to actions go in "notes".

Write \`function extract(raw, memory, info)\` returning a small plain JSON state (no functions, no cycles), run once per decision. \`memory\` is an object that persists across the decisions of one game (velocities, counters, what was seen before); \`info.lagMs\` is how many ms after this frame the decision takes effect (0 when the game waits for every decision); \`info.nowMs\` is the game time of this frame in ms (it may be missing on a replay: then frames are tickMs apart). It runs in a bare JavaScript sandbox: no DOM, no console, no require — plain JavaScript and its built-ins only. Keep it well under 5 ms. Handle things you have not seen yet (a new kind of object, other score digits): report an unknown thing with its position and size rather than dropping it, and never report decoration (backgrounds, effects, the score display) as something that matters to play.
Also give the action set: a small list of discrete choices; each has "keys" (keys held while the action is in force; [] holds nothing) or "click": true (one click on the game's centre) or "click": {"x": 0.25, "y": 0.5} (one click at that point, as fractions of the game's width and height) or "pointer": true / {"x", "y"} (the mouse button held down there while the action is in force; any other action lets it go — for an input that acts while it is held, or on its release; on a phone's touch screen a list of points holds as many fingers) or "swipe": {"from": {"x", "y"}, "to": {"x", "y"}, "ms": 150} (a finger drawn from one point to the other over ms when the action is decided, as a click; a list of swipes moves as many fingers at once — a pinch). ${LOOK_RULE}${pageButtonRule(game)}

${input.withTeacher ? `
Also write the rules as code: \`function teach(state) { … }\` returns the action id your rules choose for a state (or probabilities by action id where they leave it open). Two things a small model learns badly: a counter that only grows as the game goes on (items collected, the score, a level number, frames played) lets it act on WHEN it is — at the 37th item, this action — instead of on the situation the rules look at, so keep such counters out of the state unless a rule truly needs one; and where two or more actions are equally good (the same outcome either way), return probabilities that share between them ({\"a\": 0.5, \"b\": 0.5} for two actions a and b) rather than one pick — a single pick teaches it an arbitrary tie-break that then counts as a mistake. It runs in the same bare sandbox, once per state, with no memory — so whatever a rule needs from earlier frames must already be a state field. Where the right move depends on more than the next moment — other things moving at the same time, an action whose result shows only later — let it search: a breadth-first search over the positions that can be reached, or a short lookahead over the actions. ${TEACHER_TIME} ${NO_STATE_FRAMES} While the profile is trained, the teacher plays; afterwards a small local model is fine-tuned to make the same choices from the state alone, and plays live. The teacher and your notes are the same rules: code and words. That model reads at most ~1000 tokens of state (JSON as text), and the shorter the better: keep the state to a few dozen named fields — no raw grids, no long per-object or per-option lists; summarise them into the fields the rules compare (for a choice among many options, the predicted outcome of each ACTION, not of every option).
` : ""}
${FINE_CONTROL}

${SETBACK_RULE}

${input.realtime ? `${realtimeRule(input.realtime)}\n\n` : ""}${userNoteRule(input.userNote)}Reply with ONLY a JSON object, no prose, no code fence:
{"extractor": "<the full source of function extract(raw, memory, info) {...}>", "actions": [{"id": "...", "description": "...", "keys": []}], "notes": "<the rules the engine should apply, in terms of your state fields, a few sentences>", "tickMs": <game ms per decision; 96 unless the game needs finer control; a multiple of 16, ${MIN_PAUSED_TICK_MS} at least (a shorter one is raised to it): the page draws a frame every 16 ms of game time, so each decision then sees the same number of frames; 32 to 48 where a held key steers>, "setbackWhen": "<expression>"${input.withTeacher ? `, "teacher": "<the full source of function teach(state) {...}>"` : ""}}`;
}

export interface TunePromptInput {
    game: GameDefinition;
    engineLabel: string;
    /** The profile's teacher decides while training (it is then distilled into a small local model). */
    rules?: boolean;
    /** The games are played in real time. */
    realtime?: RealtimeTraining;
    engineMedianMs?: number;
    gameSeconds: number;
    best: Profile;
    bestResult: TuneEvidence;
    /** The latest version tried and not kept, and why it was not. */
    latest?: { profile: Profile; result: TuneEvidence; why?: string };
    history: Array<{ version?: number; mean: number | null; kept?: boolean; note?: string }>;
    windows: Array<{ id: string; frames: number; seed?: number; unread?: number[] }>;
    tests: RegressionTest[];
    /** Files in the work directory the trainer may Read. */
    files: Array<{ path: string; what: string }>;
    repair?: Array<{ test: RegressionTest; failedAt?: unknown }>;
    /** The reply that failed the tests in `repair`, as a profile and its new tests. */
    attempted?: { profile: Profile; newTests: RegressionTest[] };
    trainedHorizonS?: number;
    /** Notes from the person training the game (userNoteRule). */
    userNote?: string;
    /** The attempt before this one was cut off at its time limit (minutes), nothing of it kept: this one is to decide sooner. */
    ranOutOfTime?: number;
    /** The numbers of the version it writes are tried in a simulation of the game before it plays (practice.ts). */
    practised?: boolean;
}

/** A setback as the tuner reads it. */
export interface ShownSetback {
    atS: number;
    score: number;
    /** The saved window that ends at it. */
    window?: string;
    before?: Array<{ secondsBefore: number; state: unknown; choice: string }>;
    state?: unknown;
}

/** The setbacks of a version not kept: how many and when. What led to them is shown of the best only, which is what gets changed. */
function setbacksCounted(result: TuneEvidence): TuneEvidence {
    return {
        ...result,
        episodes: result.episodes.map((e: TuneEvidence["episodes"][number]): TuneEvidence["episodes"][number] =>
            e.setbacks ? { ...e, setbacks: { ...e.setbacks, shown: e.setbacks.shown.map(({ atS, score }: ShownSetback): ShownSetback => ({ atS, score })) } } : e
        ),
    };
}

/** What a tuner is shown of a played profile. */
export interface TuneEvidence {
    mean: number;
    extractErrors: number;
    adviceFieldsDropped: number;
    episodes: Array<
        Pick<
            EpisodeResult,
            | "episode"
            | "seed"
            | "lagMs"
            | "score"
            | "over"
            | "gameSeconds"
            | "decisions"
            | "actionCounts"
            | "firstExtractError"
            | "invalidAnswers"
            | "firstInvalidAnswer"
            | "lastTicks"
            | "samples"
            | "novel"
        > & {
            endScreenshot?: string;
            /** What went wrong while the game went on: how often, and what led to some of them. */
            setbacks?: { count: number; error?: string; shown: ShownSetback[] };
        }
    >;
}

/**
 * The profile as the tuner reads and writes it: what it may change. The teacher only when the rules decide
 * (`withTeacher`): with the engine deciding, one copied back would pass for rewritten, and a teacher written
 * for another state would be kept.
 */
export function tunableProfile(profile: Profile, withTeacher: boolean): Record<string, unknown> {
    return {
        instructions: profile.instructions,
        extractor: profile.extractor,
        actions: profile.actions,
        decideOn: profile.decideOn,
        // As it is played with the clock paused, and as a version kept from it is saved: the shortest tick at least.
        tickMs: pausedTickMs(profile),
        ...(profile.maxHoldMs !== undefined ? { maxHoldMs: profile.maxHoldMs } : {}),
        ...(profile.askWhen ? { askWhen: profile.askWhen } : {}),
        ...(profile.setbackWhen ? { setbackWhen: profile.setbackWhen } : {}),
        ...(withTeacher && profile.teacher ? { teacher: profile.teacher } : {}),
    };
}

const NAMED_NUMBERS: string =
    "THE NUMBERS IN YOUR RULES ARE TRIED FOR YOU. Before your version plays, the numbers it names are tried by the thousand in a simulation of the game, and the best are written in. So gather those worth trying " +
    "(margins, distances, times ahead, limits, strengths of a correction; 5 to 20 in all, not the game's own constants) in one object at the top of the function that uses them, `var KNOBS = { name: number, … };`, plain numbers only, " +
    "in the extractor, the teacher or both, and read them from it. Spend your effort on what numbers cannot mend: what the state does not see, and rules that are wrong or missing.";

/**
 * The tuning request. It asks for the version and a release note of it, never for the model's own thinking: a field named
 * "analysis" and "study the runs: what caused … which rule should have acted" can be taken for a request for its private
 * reasoning and declined (`reasoning_extraction`, 2026-12-30), and the training ended there.
 */
export function tunePrompt(input: TunePromptInput): string {
    const { game } = input;
    const withTeacher: boolean = input.rules === true;
    const ms: string = input.engineMedianMs ? `~${Math.round(input.engineMedianMs)} ms` : "a few hundred ms";
    const decideOn: string = `decideOn "tick": after each action the game runs tickMs of game time. decideOn "change": the action is held while the game runs in small steps, until the state changes (fields whose names contain tick/count/time/age/frame are ignored), at most maxHoldMs.`;
    // Simulated real time decides on a schedule of its own: decideOn and maxHoldMs count only with the clock paused.
    const timing: string = input.realtime?.simulated
        ? `In these games decideOn and maxHoldMs are not used: a decision is made every max(tickMs, info.lagMs) of game time, never before the last one has landed. They are used when a version plays with the clock paused (it is checked that way too): ${decideOn}`
        : decideOn;
    return `You are tuning an automated player for a browser game. It works like this:
- DIVISION OF LABOR (strict): you shape the logic (what the state computes) and the rules (the instructions); the decision engine makes every decision at play time by applying your rules to the state. So the state carries FEATURES (distances, how soon things happen, what is possible now, predicted outcomes of each action, …) and NEVER the answer: no field may name or recommend an action (fields like recommended/advice/bestAction, or any field whose value is an action id, are stripped before the engine sees the state and counted as adviceFieldsDropped). The rule that maps features to an action belongs in the instructions, written so the engine can apply it with simple comparisons of named fields.
- Every decision, a PERCEPTION step turns the game into a small JSON state: \`function extract(raw, memory, info)\` (JavaScript in a bare sandbox: no DOM, no console, no require) over the raw input. \`memory\` persists across the decisions of one game (use it for velocities, counters, etc); \`info.lagMs\` is how many ms after this frame the decision takes effect (0 when the game waits for every decision); \`info.nowMs\` is the game time of this frame in ms. A frame it makes no state of (it throws, or the page could not be read) is not decided on — the last decision stands — and is counted in extractErrors (the first error in an episode's firstExtractError; the frame's state reads { "extractorError": "<why>" }).
${input.rules
        ? `- Every decision is made by your TEACHER, \`function teach(state)\` (JavaScript in a bare sandbox, NO memory between calls: what a rule needs from earlier frames must be a state field), returning an action id (or probabilities by action id where your rules leave it open). Where the right move depends on more than the next moment (other things moving at the same time, an action whose result shows only later), it may search (a breadth-first search over the positions that can be reached, a short lookahead over the actions). ${TEACHER_TIME} It plays every game you are shown. Afterwards a small local model (Laya) is fine-tuned to make the same choices from the state alone and plays live in a few tens of milliseconds — so the state must carry everything the rules use, as plain named fields, and prefer categorical fields ("ok"/"late", true/false) over raw numbers the model would have to compare. Keep counters that only grow as the game goes on (items collected, the score, a level number, frames played) out of the state unless a rule truly needs one — the model would act on WHEN it is instead of on the situation — and where actions are equally good, share the probability between them instead of picking one (a single pick teaches an arbitrary tie-break). The model reads at most ~1000 tokens of state, and the shorter the better: a few dozen fields, no raw grids or long lists (summarise a choice among many options into the predicted outcome of each ACTION). Write the rules twice: as code in "teacher" (what decides) and in words in "instructions" (the same rules, for people and for a text engine). It must answer every state it is given: where it throws or answers no action, the last decision stands (counted in an episode's invalidAnswers, the first error in firstInvalidAnswer), and a version whose teacher fails on any state of its games is not kept. ${NO_STATE_FRAMES}`
        : `- A fast DECISION ENGINE (${input.engineLabel}, ${ms} per decision) sees { game: <that state> }, the goal, your INSTRUCTIONS text, and the ACTIONS (id + description), and picks one action. It is text-only; it follows clear rules written in terms of state fields well, but it does not do arithmetic or spatial reasoning reliably — compute what a rule needs in the extractor and give it a named field. Rules must name fields that exist in the state.`}
- ${input.realtime ? realtimeRule(input.realtime) : "The game's clock is frozen while deciding, so decision speed costs no game time."} The page runs an animation frame every 16 ms of game time: a tickMs that is a multiple of 16 gives every decision the same number of frames (33 ms would give one decision in 16 three frames). tickMs is at least ${MIN_PAUSED_TICK_MS} (two frames; a shorter one is raised to it): a decision takes the engine that plays live about that long, and a game watched at its own speed must not fall behind it — where a moment between two decisions matters, the state must say so a decision ahead. ${FINE_CONTROL} An episode ends when the game is over or its game-time budget (${input.gameSeconds} s) runs out; the number of decisions is not limited. ${timing}
- Optional askWhen: a JavaScript expression over \`state\`. When it is false the engine is not asked and its last decision stays in force (keys stay held; a click is not repeated). Every decision costs wall time, so a game watched live plays much smoother when calm stretches skip the engine — but askWhen must be true at every moment where the choice matters, and it names no action. Omit it (null) when in doubt.
- Input: an action with "keys" holds those keys; keys chosen again next decision stay held (not re-pressed); other keys are released. An action with "click": true clicks the game's centre once; "click": {"x", "y"} clicks that point (fractions of the game's width and height). An action with "pointer": true (or {"x", "y"}; a list of points on a phone: as many fingers) holds the mouse button down there while it is in force; choosing another action releases it. An action with "swipe": {"from", "to", "ms"} draws a finger (the mouse) from one point to the other when it is decided, as a click does once (a list: as many fingers at once). ${LOOK_RULE}${pageButtonRule(game)} When the same action is chosen with no change in the state twice or more, its description is marked as ignored by the game.

GAME: ${game.goal}
${scoreRule(game)}
RAW INPUT FORMAT: ${rawFormat(game)}
FILES you may Read (in the current directory):
${input.files.map((f: { path: string; what: string }): string => `  - ${f.path}: ${f.what}`).join("\n")}

HISTORY OF VERSIONS TRIED (mean score each): ${JSON.stringify(input.history)}
${input.trainedHorizonS ? `\nThe best profile was trained on games of ${input.trainedHorizonS} s; these games run up to ${input.gameSeconds} s. Things perceived for the first time after ${input.trainedHorizonS} s are listed per episode as "novel" (with a crop where there is one): later phases of the game it has never seen.\n` : ""}
BEST PROFILE SO FAR (mean score ${input.bestResult.mean}):
${JSON.stringify(tunableProfile(input.best, withTeacher))}
ITS RESULTS: ${JSON.stringify(input.bestResult)}
${input.latest ? `\nLATEST PROFILE TRIED (mean score ${input.latest.result.mean}; NOT KEPT: ${input.latest.why ?? "it did not beat the best"}):\n${JSON.stringify(tunableProfile(input.latest.profile, withTeacher))}\nITS RESULTS: ${JSON.stringify(setbacksCounted(input.latest.result))}\n` : ""}
SETBACKS. ${SETBACK_RULE} An episode's "setbacks" says how many there were ("count"), and of some what led to them: "before" (states and choices up to 4 s before it), "state" (as it was seen) and the saved "window" that ends at it. The profile's own setbackWhen found them: correct it where it misses some or finds what is none (an "error" says it failed), and keep it in step with your state's fields. The score may hardly show what a setback costs, but time, position and every bonus that builds up are lost with it: treat each as a failure to prevent, as a game's end.

SAVED FAILURE WINDOWS (the raw frames the extractor saw last before a game ended, or before a setback, replayable offline): ${JSON.stringify(input.windows)}
EXISTING REGRESSION TESTS (a new profile must keep passing them): ${JSON.stringify(input.tests)}
${input.repair ? `\nYOUR PREVIOUS ATTEMPT FAILED THESE REGRESSION TESTS. The existing tests always run and cannot be changed: fix the profile so they pass. A test of your own (in newTests) that was wrong you may rewrite or leave out.\n${JSON.stringify(input.repair).slice(0, 20_000)}\n${input.attempted ? `THAT ATTEMPT (its profile and new tests):\n${JSON.stringify({ ...tunableProfile(input.attempted.profile, withTeacher), newTests: input.attempted.newTests })}\n` : ""}` : ""}
${
    input.ranOutOfTime !== undefined
        ? `\nYOUR PREVIOUS ATTEMPT RAN OUT OF TIME. It was cut off at its ${input.ranOutOfTime}-minute limit before its reply was finished, and nothing of it was kept — what it had worked out is lost too. This attempt has the same limit. Decide sooner: make the one change you are most confident in (or a few small ones), leave out what would need long study, and write the reply in full.\n`
        : ""
}${input.practised ? `\n${NAMED_NUMBERS}\n` : ""}${userNoteRule(input.userNote)}WHAT TO IMPROVE: whatever ended or stalled a game, and each setback, first of all what several have in common, what could have been seen earlier, and a rule that should have acted and did not (a danger seen but not acted on, a rule that kept to its plan, a control too slow to hold its line). The fix may lie in the state (missing / wrong / hard-to-use fields, perception bugs), the instructions (wrong or unclear rule), the actions, or the timing (tickMs / decideOn). Write an improved profile, starting from the best one. Change what the evidence points to; keep what works.
Where you fix a failure, add regression tests that pin the fix down. A test runs the extractor over one saved window from its first frame (fresh memory; the first 3 frames are warm-up) and checks a JavaScript expression over \`state\` (and \`choice\`, the engine's decision, only if needsChoice) at the given frames ("all", or a list of frame indices). Tests may only name the windows listed above; a window's \`unread\` frames are ones the page could not be read on — the extractor never saw them, so a test checks nothing there.

Reply with ONLY a JSON object, no prose, no code fence:
{"instructions": "...", "extractor": "<full source of function extract(raw, memory, info) {...}>", "actions": [{"id": "...", "description": "...", "keys": [...] } or {"id": "...", "description": "...", "click": true | {"x": 0.25, "y": 0.5}} or {"id": "...", "description": "...", "pointer": true | {"x": 0.5, "y": 0.5}} or {"id": "...", "description": "...", "clickOn": "<selector>"} or {"id": "...", "description": "...", "swipe": {"from": {"x": 0.5, "y": 0.7}, "to": {"x": 0.5, "y": 0.3}, "ms": 150}} or {"id": "...", "description": "...", "keys": [...], "look": {"x": 120 | "<state field>", "y": 0 | "<state field>"}}], "decideOn": "tick" | "change", "tickMs": <number>, "maxHoldMs": <number>, "askWhen": "<expression over state>" | null, "setbackWhen": "<expression over state and raw>",${input.rules ? ` "teacher": "<full source of function teach(state) {...}>",` : ""} "newTests": [{"window": "<id>", "ticks": "all" | [..], "needsChoice": false, "expect": "<expression over state (and choice)>", "why": "..."}], "changes": "<release note for this version: what is different and which fault it fixes, 1-2 short sentences>"}`;
}
