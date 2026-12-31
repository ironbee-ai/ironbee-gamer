/** What the UI server answers (src/server/ui-server.ts), and the calls to it. */

export type Engine = "rules" | "laya" | "jev";
export type Pace = "watch" | "turn" | "realtime";
export type RunKind = "play" | "train" | "distill" | "test";
export type RunStatus = "running" | "done" | "stopped" | "failed";
export type Verdict = "bug" | "unclear" | "ok" | "impossible" | "missed" | "failed";
export type SeverityName = "high" | "medium" | "low";

export interface Results { mean: number; scores: number[]; seeds?: number[]; gameSeconds: number }
export interface Game {
    id: string; name: string; description?: string; url: string; tags: string[]; scoreLabel: string; source: string;
    activeVersion?: number; versions: number; results?: Results; hasThumbnail: boolean; hasLaya: boolean;
    /** The first version's mean, and the best one's: what training brought. */
    first?: number; best?: number;
    /** It has a wide picture, made for the top of the page. */
    wide: boolean;
}
export interface Version {
    version: number; createdAt: string; origin: string; note?: string; results?: Results; tests: number;
    hasTeacher: boolean; lagAware: boolean; liveOnly: boolean; source: string; active: boolean;
}
export interface Action { id: string; description: string; keys?: string[]; click?: unknown; clickOn?: string }
export interface Profile {
    version: number; instructions: string; actions: Action[]; decideOn: string; tickMs: number; maxHoldMs?: number; askWhen?: string;
    extractor: string; teacher?: string; tests: Array<{ why?: string; window: string; ticks: number | number[]; expect: string }>; results?: Results;
}
export interface PlayConfig { engine: Engine; live?: boolean; version?: number; lagMs?: number }
export interface Definition {
    id: string; name: string; url: string; goal: string; description?: string; perception: { adapter: string; read?: string }; score: { label: string };
    budgets: { gameSeconds: number; episodes: number }; configs?: PlayConfig[]; preferredConfig?: PlayConfig; preferredEngine?: Engine; credits?: string;
}
export interface Checkpoint { name: string; training: { rows?: number; minutes?: number; val_after?: { balanced?: number } } | null }
export interface Detail {
    game: Definition; source: string; profiles: Version[]; active: Profile | null; configs: PlayConfig[]; live: { why?: string }; laya: Checkpoint[];
}

export interface Health { ok: boolean; detail: string }
export interface Status {
    defaultEngine: Engine; engines: Record<Engine, Health & { python?: Health }>; running: string | null;
    trainer: Health & { provider: string; model: string; effort?: string; answeredByName?: string };
}

/** Where a fault is in a picture, in parts of its width and height; no box: it is no thing at a place. */
export interface Spot { label: string; box?: { x: number; y: number; width: number; height: number } }
export interface Clip { file: string; seconds: number; momentAt: number; part?: { from: number; to: number }; later?: boolean; spot?: Spot }
export interface Finding { kind: string; severity: SeverityName; what: string; expected: string; shot?: string; spot?: Spot; clip?: Clip; again?: boolean }
export interface Shot { file: string; gameMs: number; label: string }
export interface Case {
    id: string; title: string; area: string; why: string; how: string; expected: string; verdict: Verdict; seen: string;
    findings: Finding[]; shots: Shot[]; happenedAtMs?: number; tries: number; seed: number;
}
export interface Report { understood: string; results: Case[]; untried: string[]; stopped?: boolean }

export interface Stage { label: string; state: "done" | "current" | "todo" | "skipped"; detail?: string }
export interface Progress { stages: Stage[]; fraction?: number; overall: number; eta?: string; results: string[]; stepAt?: number }
export interface Episode {
    episode: number; seed?: number; score: number; over: boolean; gameSeconds: number; wallSeconds?: number; decisions: number;
    engineMedianMs?: number; actionCounts: Record<string, number>; endScreenshot?: string; version?: number; stopped?: boolean;
}
export interface Check { verdict: string; why: string; version: number; slow?: Record<string, number>; played: Record<string, number>; rules?: Record<string, number> }
export interface Run {
    id: string; kind: RunKind; gameId: string; gameName: string; version?: number; engine: string; status: RunStatus; phase: string; phaseAt?: number; startedAt: number; endedAt?: number;
    settings: { episodes: number; gameSeconds: number; seeds?: number[]; pace?: string; iterations?: number }; episodes: Episode[]; mean?: number; video?: string; error?: string;
    log?: string[]; savedVersions?: number[]; progress?: Progress; edge?: Report;
    improve?: { engine: string; live: boolean; before?: Check; after?: Check; outcome?: string; done?: string[] };
}
export interface Tick {
    t: number; gameMs: number; state: unknown; choice: string; asked: boolean; fruitless?: boolean; score?: number; episode: number; decisions: number;
    speed?: number; engineMs?: number; probabilities?: Record<string, number>;
}

export interface TrainerModel { id: string; name: string; default?: boolean; efforts?: string[]; defaultEffort?: string; answeredByName?: string }
export interface TrainerSettings {
    provider: string; model: string; effort: string | null; fromEnv: boolean; aliasesDue: boolean;
    providers: Array<{ provider: string; label: string; ok: boolean; detail: string; reads: string; models: TrainerModel[] }>;
}
export interface TestSettings { lowFaults: boolean }

export interface SharedGame {
    id: string; name: string; size: number; scoreLabel: string; state: "missed" | "missing" | "built-in" | "installed" | "update" | "local";
    plays: Array<{ engine: Engine; live?: boolean; version?: number; mean?: number }>;
    pull?: { phase: string; doneBytes: number; totalBytes: number; error?: string } | null;
}
export interface Shared { repo: string; updatedAt?: string | null; error?: string | null; games: SharedGame[] }

export async function api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const response: Response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const data: { error?: string } = (await response.json().catch((): object => ({}))) as { error?: string };
    if (!response.ok) {
        throw new Error(data.error ?? `HTTP ${response.status}`);
    }
    return data as T;
}

export const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));
export const coverOf = (id: string): string => `/api/games/${id}/cover`;
export const wideOf = (id: string): string => `/api/games/${id}/wide`;
export const fileOf = (run: string, file: string): string => `/api/runs/${encodeURIComponent(run)}/files/${file.split("/").map(encodeURIComponent).join("/")}`;
