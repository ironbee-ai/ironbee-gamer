/**
 * Edge cases of a game: what the tester works out from how the game is played and from its code, how each is
 * tried, and what came of it. A report is kept with its run (`run.json`) and written beside its pictures.
 */

import { Viewport } from "../devtools/protocol";

/** What part of a game an edge case is about. */
export enum EdgeArea {
    /** What the rules say happens: winning, losing, scoring. */
    RULES = "rules",
    /** As far as a thing goes: the edge of the world, the top speed, a near miss. */
    LIMITS = "limits",
    /** What a player's hands can do: opposite keys, all at once, nothing at all. */
    INPUT = "input",
    /** Something done at an awkward moment: during a fall, on the first frame. */
    TIMING = "timing",
    /** Pause, restart, the end screen, a menu while playing. */
    FLOW = "flow",
    /** What is drawn: another window size, a scene the camera seldom sees. */
    VISUAL = "visual",
}

/** What came of an edge case. */
export enum EdgeVerdict {
    /** It happened, and the game did what it should. */
    OK = "ok",
    /** It happened, and something is wrong: the findings say what. */
    BUG = "bug",
    /** The game's own rules or code do not let it happen (said why). */
    IMPOSSIBLE = "impossible",
    /** It was tried and did not happen. */
    MISSED = "missed",
    /** It happened, and whether the game did right cannot be told from what was seen. */
    UNCLEAR = "unclear",
    /** It could not be tried or judged: the browser, the trainer or the script failed. */
    FAILED = "failed",
}

export enum FindingKind {
    /** The game does something it should not. */
    BEHAVIOUR = "behaviour",
    /** Something is drawn wrong: missing, cut off, through another thing, unreadable. */
    VISUAL = "visual",
    /** The page's own code threw, or its clock stopped. */
    ERROR = "error",
}

export enum Severity {
    HIGH = "high",
    MEDIUM = "medium",
    LOW = "low",
}

/** An edge case as worked out: what it is, how it is tried, what should happen. */
export interface EdgeCase {
    id: string;
    title: string;
    area: EdgeArea;
    why: string;
    /** How it is tried, in words. */
    how: string;
    /** What the game should do. */
    expected: string;
    /** What the pictures should show. */
    look: string;
    /** `function drive(input, memory, info)`: the inputs, a tick at a time (src/edge/drive.ts). */
    script: string;
    /** The page expression read beside the raw input on each tick (its round's). */
    watch?: string;
    /** The longest it is tried for, in game seconds. */
    seconds: number;
    tickMs?: number;
    seed?: number;
    viewport?: Viewport;
    /** Game seconds it goes on after it happened, to see what comes of it. */
    afterSeconds?: number;
    /** Goes on after the game says it is over (a restart from the end screen). */
    afterOver?: boolean;
}

/** A picture taken while a case was tried. */
export interface EdgeShot {
    /** Its path in the run's folder. */
    file: string;
    gameMs: number;
    label: string;
}

/** A tick of a case as kept: what was held, and what the game said. */
export interface EdgeTick {
    ms: number;
    hold?: string[];
    /** Anything beside the held keys, in words. */
    input?: string;
    note?: string;
    facts?: unknown;
    score?: unknown;
}

/** A case tried once. */
export interface EdgeTry {
    /** When the script said it happened; none: it never did. */
    happenedAtMs?: number;
    happened?: string;
    gameMs: number;
    over: boolean;
    shots: EdgeShot[];
    ticks: EdgeTick[];
    /** The page's own errors, each once. */
    pageErrors: string[];
    /** The longest the game's reading stood still, when long enough to say. */
    stillMs?: number;
    /** What stopped the try: the script threw, the page went away. */
    error?: string;
}

/** Where a fault is in a picture. */
export interface EdgeSpot {
    /** What to see there, in a few words. */
    label: string;
    /** The place, in parts (0 to 1) of the picture's width and height; none: it is no thing at a place (a key that does nothing). */
    box?: { x: number; y: number; width: number; height: number };
}

/** A fault's moments as a video. */
export interface EdgeClip {
    /** Its path in the run's folder. */
    file: string;
    /** How long it is, in game seconds. */
    seconds: number;
    /** Where in it the fault shows, in game seconds. */
    momentAt: number;
    /** The file is a whole recording (no ffmpeg to cut it): the seconds of it to show. */
    part?: { from: number; to: number };
    /** Filmed on a later try, not on the one that was judged. */
    later?: boolean;
    /** Where the fault is in the frame at `momentAt`. */
    spot?: EdgeSpot;
}

export interface EdgeFinding {
    kind: FindingKind;
    severity: Severity;
    what: string;
    expected: string;
    /** The picture that shows it, by its path in the run's folder. */
    shot?: string;
    /** Where the fault is in `shot`. */
    spot?: EdgeSpot;
    /** The seconds around it; none: nothing was filmed. */
    clip?: EdgeClip;
    /** Seen again when the case was tried once more; none: it was not tried again. */
    again?: boolean;
}

export interface EdgeResult {
    id: string;
    title: string;
    area: EdgeArea;
    why: string;
    how: string;
    expected: string;
    verdict: EdgeVerdict;
    /** What was seen, in a sentence or two. */
    seen: string;
    findings: EdgeFinding[];
    shots: EdgeShot[];
    happenedAtMs?: number;
    /** Times it was tried. */
    tries: number;
    seed: number;
}

export interface EdgeReport {
    gameId: string;
    gameName: string;
    /** What the trainer took the game to be. */
    understood: string;
    results: EdgeResult[];
    /** Cases worked out and not tried: the run was stopped. */
    untried: string[];
    stopped?: boolean;
}
