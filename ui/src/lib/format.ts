/** Numbers, days and results in words, and how a game stands. */

import type { Case, Episode, Finding, Game, Run, Verdict } from "@/lib/api";
import type { State } from "@/lib/store";

export const num = (x: number): string => x.toLocaleString("en-US", { maximumFractionDigits: Math.abs(x) >= 100 ? 0 : 1 });
const UNITS: Record<string, string> = { "% of the tower climbed": "% climbed", "road segments driven": "segments", "coins eaten": "coins", "tiles run": "tiles", "dots popped": "dots" };
/** What a score counts, in a few words: the first part of a long one ("map cells explored + 1000 a level"). */
export const unit = (label: string): string => UNITS[label] ?? label.split(" + ")[0];
export const score = (label: string, v: number): string => (unit(label).startsWith("%") ? `${num(v)}${unit(label)}` : `${num(v)} ${unit(label)}`);
export const plural = (n: number, one: string): string => `${num(n)} ${one}${n === 1 ? "" : "s"}`;
export const capital = (s: string): string => (/^v\d/.test(s) ? s : s.charAt(0).toUpperCase() + s.slice(1));
export const day = (t: number | string): string => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export const time = (t: number): string => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const dayTime = (t: number): string => `${day(t)}, ${time(t)}`;
export const when = (t: number): string => (new Date(t).toDateString() === new Date().toDateString() ? "today" : `on ${day(t)}`);
export const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

export const isOwn = (g: Game): boolean => g.source === "user";
export const isTrained = (g: Game): boolean => g.versions > 1;
/** How many times higher the best version scores than the first one. */
export const gain = (g: Game): number => (isTrained(g) && g.first && g.best ? g.best / g.first : 0);
export const times = (x: number): string => `${x >= 10 ? Math.round(x) : x.toFixed(1)}x`;

// ---------- tests ----------

export const VERDICT: Record<Verdict, string> = { bug: "Fault", unclear: "Unclear", ok: "Works", impossible: "Not possible", missed: "Not reached", failed: "Not tried" };
const ORDER: Verdict[] = ["bug", "unclear", "missed", "failed", "impossible", "ok"];
const WEIGHT: Record<string, number> = { high: 0, medium: 1, low: 2 };
export const SEVERITY: string[] = ["Serious", "Medium", "Low"];
export const weight = (f: Finding): number => WEIGHT[f.severity] ?? 1;
export const worst = (c: Case): number => Math.min(2, ...c.findings.map(weight));
export const sorted = (cases: Case[]): Case[] => [...cases].sort((a: Case, b: Case): number => ORDER.indexOf(a.verdict) - ORDER.indexOf(b.verdict) || worst(a) - worst(b));
export const faults = (cases: Case[]): Case[] => cases.filter((c: Case): boolean => c.verdict === "bug");
/** The picture that shows a fault, else the last one of the try. */
export const shotOf = (c: Case, f?: Finding): string | undefined => f?.shot ?? c.shots[c.shots.length - 1]?.file;
/** A game's last test that went to its end; none: the last one that judged something. */
export function testOf(runs: Run[], id: string): Run | undefined {
    const judged: Run[] = runs.filter((r: Run): boolean => r.kind === "test" && r.gameId === id && r.status !== "running" && (r.edge?.results.length ?? 0) > 0);
    return judged.find((r: Run): boolean => r.status === "done") ?? judged[0];
}
/** Its best score: a version's average, else the best play that was kept. */
export function bestOf(g: Game, runs: Run[]): number | undefined {
    const played: number[] = runs.filter((r: Run): boolean => r.gameId === g.id && r.kind === "play" && Boolean(r.mean)).map((r: Run): number => r.mean!);
    return g.best ?? (played.length ? Math.max(...played) : undefined);
}
/** Something came of it: a run stopped before its first game or case says nothing. */
export const cameToSomething = (r: Run): boolean => r.status === "running" || r.episodes.some((e: Episode): boolean => e.gameSeconds > 0) || (r.mean !== undefined && r.status === "done") || Boolean(r.edge?.results.length) || Boolean(r.savedVersions?.length);

export type Standing = "serious" | "medium" | "good" | "new";
export function standing(g: Game, runs: Run[]): Standing {
    const found: Case[] = faults(testOf(runs, g.id)?.edge?.results ?? []);
    return found.some((c: Case): boolean => worst(c) === 0) ? "serious" : found.length ? "medium" : isTrained(g) ? "good" : "new";
}

// ---------- runs ----------

export const KIND: Record<Run["kind"], string> = { play: "Play", train: "Training", distill: "Laya's lesson", test: "Test" };
export const labelOf = (s: State, id: string): string => s.games.find((g: Game): boolean => g.id === id)?.scoreLabel ?? "points";
export function resultOf(r: Run, label: string): string {
    if (r.kind === "test") {
        const n: number = r.edge?.results.length ?? 0;
        return n ? `${plural(faults(r.edge!.results).length, "fault")} in ${plural(n, "case")}` : r.status === "failed" ? "It failed" : "Nothing tried";
    }
    if (r.savedVersions?.length) {
        return `Made ${r.savedVersions.map((v: number): string => `v${v}`).join(", ")}`;
    }
    const mean: number | undefined = r.mean ?? r.episodes[r.episodes.length - 1]?.score;
    return mean !== undefined ? score(label, mean) : r.status === "failed" ? "It failed" : r.kind === "play" ? "No score" : capital(r.status);
}
export const endOf = (e: Episode): string => (e.stopped ? "Stopped" : e.over ? "Game over" : "Time ran out");
export function howEnded(r: Run): string {
    const last: Episode | undefined = r.episodes[r.episodes.length - 1];
    return r.status === "failed" ? "It failed" : r.kind === "play" && last ? endOf(last) : capital(r.status);
}
