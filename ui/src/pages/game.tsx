import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, BugIcon, CheckIcon, ChevronRightIcon, GraduationCapIcon, PlayIcon, SlidersHorizontalIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, coverOf, fileOf, wideOf, type Detail, type Engine, type Episode, type Game, type Pace, type Run, type Stage as Step, type Version } from "@/lib/api";
import { bestOf, capital, clock, dayTime, endOf, faults, isTrained, num, plural, score, testOf, unit } from "@/lib/format";
import { distillRefusal, engineName, ENGINES, fallbackEngine, isLive, learnt, offered, trainRefusal, versionFor, whyNever, whyNot } from "@/lib/play";
import { go } from "@/lib/route";
import { complain, dismiss, distill, doing, get, loadDetail, play, set, setSetup, stop, useStore, wantedEngine, watchFrames } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Choice, Radios } from "@/parts/choice";
import { Report } from "@/parts/report";
import { Episodes, Log, RunView } from "@/parts/run-view";
import { RunsTable } from "@/parts/runs-table";
import { Screen } from "@/parts/screen";
import { donePart } from "@/parts/shell";
import { Versions } from "@/parts/versions";
import { Loading, Since, stepOf, stepSince } from "@/parts/working";
import { Cover } from "@/parts/cover";

const CLOCKS: Array<{ value: Pace; label: string }> = [{ value: "watch", label: "Waits for each decision" }, { value: "turn", label: "As fast as it can" }, { value: "realtime", label: "Real time, never waits" }];
/** The run in progress, or just over, of this game. */
const useMine = (id: string): Run | null => useStore((s) => (s.run?.gameId === id ? s.run : null));

/** No picture has come for a while: the trainer writes, the numbers are tried, the next game loads. */
function useQuiet(on: boolean): boolean {
    const [quiet, setQuiet] = useState(false);
    useEffect(() => {
        if (!on) { return; }
        let timer: ReturnType<typeof setTimeout>;
        const wait = (): void => { clearTimeout(timer); timer = setTimeout(() => setQuiet(true), 2500); };
        const stopWatching = watchFrames(() => { setQuiet(false); wait(); });
        wait();
        return () => { clearTimeout(timer); stopWatching(); setQuiet(false); };
    }, [on]);
    return quiet;
}

function Stage({ g }: { g: Game }) {
    const run = useMine(g.id);
    const seen = useStore((s) => s.seen);
    const on: boolean = run?.status === "running";
    // A play has begun with its first reading: until then its page loads, though pictures of it come.
    const begun = useStore((s) => (s.run?.kind === "play" ? s.tick !== null : s.seen));
    const quiet: boolean = useQuiet(on && run?.kind !== "play");
    const waits: boolean = on && (!begun || quiet);
    const last: Episode | undefined = run?.episodes[run.episodes.length - 1];
    const words: string = !run ? "" : on ? (waits ? stepOf(run) : "") : run.status === "failed" ? `It failed. ${run.error ?? run.phase}` : run.kind === "play" && last ? `${endOf(last)}, ${score(g.scoreLabel, last.score)}` : run.status === "stopped" ? "Stopped" : "";
    const end: string | undefined = run && !on && last?.endScreenshot ? fileOf(run.id, last.endScreenshot) : undefined;
    return (
        <figure className="relative aspect-video overflow-hidden rounded-md bg-black/55 ring-1 ring-border">
            {run && seen ? <div className={cn("size-full transition-opacity duration-300", waits && "opacity-45")}><Screen key={run.id} name={g.name} /></div> : <Cover src={end ?? (g.wide ? wideOf(g.id) : coverOf(g.id))} alt={g.name} className={cn("size-full", end || !g.wide ? "object-contain" : "object-cover", on && "opacity-45")} />}
            {words && <figcaption role={run?.status === "failed" ? "alert" : "status"} className="absolute bottom-4 left-4 max-w-[calc(100%-2rem)] rounded-md bg-black/80 px-3 py-2 text-sm text-white">{run && waits ? <span className="flex items-center gap-2.5"><Spinner />{words}<Since since={stepSince(run)} className="text-white/70" /></span> : words}</figcaption>}
        </figure>
    );
}

/** A button that says what it is for: its icon, its name, a line under it. */
const Action = ({ icon: Icon, name, note, className, children, ...props }: { icon: typeof BugIcon; name: string; note: string; children?: React.ReactNode } & React.ComponentProps<typeof Button>) => (
    <Button variant="secondary" className={cn("h-auto justify-start gap-3 px-3 py-2.5 text-left", className)} {...props}>
        <Icon className="size-5 text-primary" />
        <span className="flex min-w-0 flex-1 flex-col"><span>{name}</span><span className="truncate text-xs font-normal text-foreground/70 tabular-nums">{note}</span></span>
        {children}
    </Button>
);

function Setup({ g, d }: { g: Game; d: Detail }) {
    const status = useStore((s) => s.status);
    const s = useStore((x) => x.setups[g.id]);
    const wanted: Engine = useStore((x) => wantedEngine(x, g.id));
    const busy = useStore((x) => x.run?.status === "running");
    const starting = useStore((x) => x.starting === g.id);
    const [more, setMore] = useState(false);
    const picked: number | undefined = s?.version;
    const { engine, pace } = fallbackEngine(d, status, wanted, s?.pace, picked);
    const { version, fixed } = versionFor(d, engine, isLive(pace), picked);
    const refused: string = !d.active ? "It plays after its first training: the trainer writes its rules and tries them in the game." : whyNot(d, status, engine, isLive(pace), picked) ? `No player can play it now: ${whyNot(d, status, engine, isLive(pace), picked)}.` : "";
    const seconds: number = s?.seconds ?? d.game.budgets.gameSeconds, episodes: number = s?.episodes ?? d.game.budgets.episodes, seed: string = s?.seed ?? "";
    // Laya's model is loaded as soon as it is chosen, so Play does not wait for it.
    const warm: string = engine === "laya" && !refused && !busy ? `${g.id}/${version ?? ""}` : "";
    useEffect(() => { if (warm) { api("POST", "/api/laya/warm", { gameId: g.id, version }).catch(() => undefined); } }, [warm]);
    const dialog = (name: "train" | "test"): void => set({ dialog: { name, game: g.id } });
    const versions: Version[] = [...d.profiles].sort((a, b) => b.version - a.version);
    return (
        <Card className="h-full">
            <CardContent className="flex flex-1 flex-col gap-5">
                {!more ? <Radios label="Who plays" value={engine} onChange={(e) => setSetup(g.id, { engine: e })} items={ENGINES.map((e) => { const why: string = d.active ? whyNever(d, status, e.id, picked) : ""; return { value: e.id, label: e.name, off: Boolean(why), note: why && why.length < 28 ? why : why ? "not ready" : e.speed }; })} /> : (
                    <FieldGroup className="grid grid-cols-2 gap-4">
                        <Choice id="version" label="Version" value={version ? String(version) : ""} disabled={fixed || !versions.length} items={versions.map((v) => ({ value: String(v.version), label: `v${v.version}${v.active ? ", in use" : ""}` }))} onChange={(v) => setSetup(g.id, { version: Number(v) })} />
                        <Field><FieldLabel htmlFor="seconds">Seconds</FieldLabel><Input id="seconds" type="number" min={5} value={seconds || ""} onChange={(e) => setSetup(g.id, { seconds: Number(e.target.value) })} /></Field>
                        <Field><FieldLabel htmlFor="episodes">Times</FieldLabel><Input id="episodes" type="number" min={1} value={episodes || ""} onChange={(e) => setSetup(g.id, { episodes: Number(e.target.value) })} /></Field>
                        <Field><FieldLabel htmlFor="seed">Seed</FieldLabel><Input id="seed" inputMode="numeric" placeholder="Random" value={seed} onChange={(e) => setSetup(g.id, { seed: e.target.value.trim() })} /></Field>
                        <div className="col-span-2"><Choice id="clock" label="Game clock" value={pace} items={CLOCKS.map((c) => ({ ...c, off: Boolean(whyNot(d, status, engine, isLive(c.value), picked)) }))} onChange={(p) => setSetup(g.id, { pace: p })} /></div>
                    </FieldGroup>
                )}
                <div className="flex flex-col gap-3">
                    {/* A game no version plays yet: its first training is the one thing to do, so that is the big button. */}
                    {d.active ? <Button size="lg" className="w-full" disabled={Boolean(refused) || busy} busy={starting} onClick={() => void play(g.id)}><PlayIcon data-icon="inline-start" className="fill-current" />Play</Button> : <Button size="lg" className="w-full" disabled={busy} onClick={() => dialog("train")}><GraduationCapIcon data-icon="inline-start" />Train it first</Button>}
                    {!more && <div className="grid grid-cols-2 gap-3">
                        {d.active ? <Action icon={GraduationCapIcon} name="Train" note="Play better" disabled={busy} onClick={() => dialog("train")} /> : <Action icon={PlayIcon} name="Play" note="After training" disabled />}
                        <Action icon={BugIcon} name="Test" note="Look for faults" disabled={busy} onClick={() => dialog("test")} />
                    </div>}
                    {(refused || busy) && <p className={cn("text-[0.8rem]", d.active || busy ? "text-muted-foreground" : "leading-relaxed")}>{busy ? "Another run is on. Stop it, or wait for its end." : refused}</p>}
                </div>
                <div className="mt-auto">
                    {more ? <Button variant="secondary" className="w-full" onClick={() => setMore(false)}><ArrowLeftIcon data-icon="inline-start" />Back to the players</Button> : (
                        <Action icon={SlidersHorizontalIcon} name="Change the settings" note={`${version ? `v${version}, ` : ""}${seconds} seconds, ${seed ? `seed ${seed}` : "random seed"}`} className="w-full" onClick={() => setMore(true)}>
                            <ChevronRightIcon className="text-foreground/70" />
                        </Action>
                    )}
                </div>
            </CardContent>
        </Card>
    );
}

const Fact = ({ name, value }: { name: string; value: string }) => <div className="flex items-baseline justify-between gap-3 text-sm"><dt className="text-muted-foreground">{name}</dt><dd className="font-medium tabular-nums">{value}</dd></div>;

/** What a play reads now: this part alone is drawn with every reading. */
function Reading({ g, run }: { g: Game; run: Run }) {
    const t = useStore((s) => s.tick);
    const last: Episode | undefined = run.episodes[run.episodes.length - 1];
    const on: boolean = run.status === "running";
    const now: number | undefined = on ? t?.score : last?.score ?? t?.score;
    // The rules are always sure: only a model weighs one choice against another.
    const chances: Array<[string, number]> = run.engine === "rules" ? [] : Object.entries(t?.probabilities ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 3);
    return (
        <>
            <p className="flex flex-col gap-1">
                <span className="text-[2.75rem] leading-none font-semibold tracking-tight tabular-nums">{now === undefined ? (on ? "0" : "No score") : num(now)}</span>
                <span className="text-sm text-muted-foreground">{unit(g.scoreLabel)}{run.settings.episodes > 1 && `, game ${t?.episode ?? 1} of ${run.settings.episodes}`}</span>
            </p>
            <Progress value={on ? donePart(run, t?.gameMs ?? 0) ?? 0 : 100} aria-label="Time played" />
            <dl className="flex flex-col gap-1.5">
                <Fact name="Game time" value={clock((t?.gameMs ?? 0) / 1000)} />
                <Fact name="Decisions" value={num(t?.decisions ?? last?.decisions ?? 0)} />
                {t?.engineMs !== undefined && <Fact name="Time per decision" value={t.engineMs < 1 ? "under 1 ms" : `${num(t.engineMs)} ms`} />}
                {t?.speed !== undefined && <Fact name="Speed" value={`${t.speed.toFixed(1)}x`} />}
                {t && <Fact name="Now" value={t.choice} />}
            </dl>
            {chances.length > 1 && <div className="flex flex-col gap-1.5">{chances.map(([k, p]) => <div key={k} className="grid grid-cols-[6rem_1fr_2.5rem] items-center gap-3 text-[0.8rem]"><span className={cn("truncate", k === t?.choice ? "text-foreground" : "text-muted-foreground")}>{k}</span><span className="h-1.5 overflow-hidden rounded-sm bg-muted"><span className={cn("block h-full", k === t?.choice ? "bg-primary" : "bg-foreground/50")} style={{ width: `${p * 100}%` }} /></span><span className="text-right tabular-nums">{Math.round(p * 100)}%</span></div>)}</div>}
        </>
    );
}

const Stages = ({ run }: { run: Run }) => (
    <ol className="flex flex-col gap-0.5">
        {run.progress!.stages.map((s: Step, i) => (
            <li key={s.label} className={cn("flex items-center gap-3 rounded-md p-2", s.state === "current" && run.status === "running" && "items-start bg-accent")}>
                <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted text-xs font-medium tabular-nums", s.state === "done" && "bg-primary text-primary-foreground")}>{s.state === "done" ? <CheckIcon className="size-3.5" strokeWidth={3} /> : s.state === "current" && run.status === "running" ? <Spinner /> : i + 1}</span>
                <span className="flex min-w-0 flex-1 flex-col"><span className={cn("text-sm font-medium", s.state === "current" ? "leading-snug" : "truncate", s.state !== "current" && s.state !== "done" && "text-muted-foreground")}>{s.label}</span>{s.detail && <span className={cn("text-[0.8rem] text-muted-foreground tabular-nums", s.state === "current" ? "leading-snug" : "truncate")}>{capital(s.detail)}</span>}</span>
                {s.state === "current" && run.status === "running" && <Since since={stepSince(run)} className="self-start pt-0.5 text-[0.8rem] text-muted-foreground" />}
            </li>
        ))}
    </ol>
);

/** What stands where the settings were, while the game is played, trained or tested and once it is over. */
function Running({ g, run }: { g: Game; run: Run }) {
    const on: boolean = run.status === "running";
    const stopping = useStore((s) => s.stopping === run.id);
    const starting = useStore((s) => s.starting === g.id);
    const cases = run.edge?.results ?? [];
    const over: Record<Run["kind"], string> = { play: "Played", train: "Training done", distill: "Laya has learnt it", test: "Test done" };
    const title: string = on ? doing[run.kind] : run.status === "done" ? over[run.kind] : run.status === "failed" ? "It failed" : "Stopped";
    const refused: boolean = Boolean(run.progress?.results.some((r) => r.includes("Claude refused this request")));
    const part: number | null = run.kind === "play" ? null : donePart(run, 0);
    return (
        <Card className="h-full">
            <CardContent className="flex flex-1 flex-col gap-4">
                <div className="flex items-center justify-between">
                    <span className="flex items-center gap-2 text-sm font-medium" role="status">{on && (run.kind === "test" || !run.progress) && <Spinner />}{title}{on && run.kind !== "play" && <Since since={run.startedAt} className="font-normal text-muted-foreground" />}</span>
                    <span className="text-sm text-muted-foreground tabular-nums">{on && part !== null ? `${Math.round(part)}%` : engineName(run.engine)}</span>
                </div>
                {run.kind === "play" && <Reading g={g} run={run} />}
                {(run.kind === "train" || run.kind === "distill") && <>
                    {on && part !== null && <Progress value={part} className="running" aria-label={title} />}
                    {run.progress && <Stages run={run} />}
                    <p className="text-sm text-muted-foreground">{on ? (run.progress?.eta ? `${capital(run.progress.eta.replace(/^~/, "about "))} left` : run.progress ? "" : capital(run.phase)) : run.savedVersions?.length ? `It made ${run.savedVersions.map((v) => `v${v}`).join(", ")}.` : run.status === "done" && run.kind === "train" && !refused ? "No version scored higher, so nothing changed." : ""}</p>
                    {!on && refused && <p role="alert" className="text-sm leading-relaxed text-medium">Claude refused to write new rules: its own safety check stopped the answer. This is not a fault of the game or of Gamer, and {g.activeVersion ? `v${g.activeVersion} plays as before` : "nothing was changed"}.</p>}
                </>}
                {run.kind === "test" && <>
                    <p className="flex flex-col gap-1"><span className="text-[2.75rem] leading-none font-semibold tracking-tight tabular-nums">{faults(cases).length}</span><span className="text-sm text-muted-foreground">faults in {plural(cases.length, "case")} {on ? "so far" : ""}</span></p>
                    {on && part !== null && <Progress value={part} className="running" aria-label="Testing" />}
                    {on && <p className="flex items-start justify-between gap-3 text-sm leading-relaxed"><span>{capital(run.phase)}</span><Since since={stepSince(run)} className="text-[0.8rem] leading-relaxed text-muted-foreground" /></p>}
                </>}
                {run.status === "failed" && <p className="text-sm leading-relaxed text-destructive">{run.error}</p>}
                <div className="mt-auto flex flex-col gap-3">
                    {on ? <Button size="lg" variant="destructive" className="w-full" busy={stopping} onClick={stop}><SquareIcon data-icon="inline-start" className="fill-current" />{stopping ? "Stopping" : "Stop"}</Button> : <>
                        {run.kind === "test" ? cases.length > 0 && <Button size="lg" onClick={() => { dismiss(); go({ page: "game", id: g.id, tab: "faults" }); }}>See the results</Button> : <Button size="lg" disabled={!g.activeVersion} busy={starting} onClick={() => void play(g.id)}><PlayIcon data-icon="inline-start" className="fill-current" />{run.kind === "play" ? "Play again" : "Play it now"}</Button>}
                        <Button variant="secondary" onClick={dismiss}>Back to settings</Button>
                    </>}
                </div>
            </CardContent>
        </Card>
    );
}

/** The mean of each version, over games of the same length as the newest one's. */
function Scores({ g, d }: { g: Game; d: Detail }) {
    const measured: Version[] = d.profiles.filter((v) => v.results).sort((a, b) => a.version - b.version);
    const length: number | undefined = measured[measured.length - 1]?.results?.gameSeconds;
    const rows = measured.filter((v) => v.results!.gameSeconds === length).map((v) => ({ v: v.version, mean: v.results!.mean }));
    const top: number = Math.max(1, ...rows.map((r) => r.mean)) * 1.12;
    const x = (i: number): number => (rows.length > 1 ? 3 + (94 * i) / (rows.length - 1) : 50), y = (m: number): number => 100 - (100 * Math.max(0, m)) / top;
    const line: string = rows.map((r, i) => `${i ? "L" : "M"}${x(i)} ${y(r.mean)}`).join(" ");
    const every: number = Math.ceil(rows.length / 10);
    return (
        <Card>
            <CardHeader><CardTitle className="font-medium">Score by version</CardTitle><CardDescription>{rows.length > 1 ? `Average ${unit(g.scoreLabel)} of each version the trainer wrote` : "It has not been trained yet"}</CardDescription></CardHeader>
            <CardContent>
                {rows.length > 1 ? (
                    <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-xs text-muted-foreground tabular-nums">
                        <div className="relative h-56 w-12">{[0, 0.5, 1].map((k) => <span key={k} className="absolute right-0 translate-y-1/2" style={{ bottom: `${(k * 100) / 1.12}%` }}>{num((k * top) / 1.12)}</span>)}</div>
                        <div className="relative h-56">
                            {[0, 0.5, 1].map((k) => <span key={k} className="absolute inset-x-0 border-t" style={{ bottom: `${(k * 100) / 1.12}%` }} />)}
                            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden="true"><path d={`${line} L${x(rows.length - 1)} 100 L${x(0)} 100 Z`} fill="var(--chart-1)" opacity="0.12" /><path d={line} fill="none" stroke="var(--chart-1)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /></svg>
                            {rows.map((r, i) => <button key={r.v} type="button" aria-label={`Version ${r.v}, ${score(g.scoreLabel, r.mean)}`} onClick={() => go({ page: "game", id: g.id, tab: "versions", item: String(r.v) })} className="group absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center outline-none" style={{ left: `${x(i)}%`, top: `${y(r.mean)}%` }}><span className="size-2.5 rounded-full border-2 border-primary bg-background group-hover:bg-primary group-focus-visible:bg-primary group-focus-visible:ring-2 group-focus-visible:ring-ring" /><span className="pointer-events-none absolute bottom-full z-10 mb-1 hidden rounded-md bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap text-foreground ring-1 ring-border group-hover:block group-focus-visible:block">v{r.v}, {score(g.scoreLabel, r.mean)}</span></button>)}
                        </div>
                        <span /><div className="relative h-4">{rows.map((r, i) => (i % every === 0 || i === rows.length - 1) && <span key={r.v} className="absolute -translate-x-1/2" style={{ left: `${x(i)}%` }}>v{r.v}</span>)}</div>
                    </div>
                ) : <div className="flex flex-col items-start gap-4"><p className="flex flex-col gap-1"><span className="text-3xl font-semibold tracking-tight tabular-nums">{rows.length ? score(g.scoreLabel, rows[0].mean) : "No score yet"}</span><span className="text-muted-foreground">Each training round adds a version.</span></p><Button variant="secondary" onClick={() => set({ dialog: { name: "train", game: g.id } })}><GraduationCapIcon data-icon="inline-start" />Train {g.name}</Button></div>}
            </CardContent>
        </Card>
    );
}

const ADAPTERS: Record<string, string> = { phaser: "Phaser's objects", pixi: "PixiJS objects", cocos: "the Cocos scene", three: "the 3D scene", canvas2d: "what is drawn", pixels: "its pixels", unity: "Unity's objects" };
/** What was done to get the game ready, and what is left to do. */
function Ready({ g, d }: { g: Game; d: Detail }) {
    const status = useStore((s) => s.status);
    const busy = useStore((s) => s.run?.status === "running");
    const engine: Engine = useStore((s) => wantedEngine(s, g.id));
    const known: number[] = learnt(d);
    const refusal: string = d.active ? distillRefusal(d, status) : "";
    const live: string = whyNot(d, status, "laya", true), liveVersion: number | undefined = offered(d, "laya", true)?.version;
    const teachLive: boolean = liveVersion !== undefined && !known.includes(liveVersion) && d.profiles.some((p) => p.version === liveVersion && p.hasTeacher) && status?.engines.laya.python?.ok !== false;
    const dialog = (forLive: boolean): void => { if (forLive) { setSetup(g.id, { pace: "realtime" }); } set({ dialog: { name: "train", game: g.id } }); };
    const steps: Array<{ done: boolean; text: string; why?: string; label?: string; act?: () => void }> = [
        { done: true, text: "Added", why: `reads ${d.game.perception.read ? "the game's own state" : ADAPTERS[d.game.perception.adapter] ?? "the game"}` },
        { done: Boolean(d.active), text: d.active ? "Has rules" : "No rules yet", why: d.active ? `v${d.active.version} in use, training looks for a better one` : trainRefusal(status, engine, false) || "the first training writes them", label: d.active ? "Train more" : "Train", act: () => dialog(false) },
        { done: known.length > 0, text: known.length ? "Laya knows it" : "Laya has not learnt it", why: known.length ? `learnt v${known[0]}` : !d.active ? "after the training" : refusal || "a small local model, about an hour", ...(d.active && !refusal ? { label: known.length ? "Teach again" : "Teach Laya", act: () => void distill(g.id) } : {}) },
        { done: !live, text: live ? "Not in real time yet" : "Plays in real time", why: live ? (!d.game.configs && d.live.why) || live : `with Laya${liveVersion ? `, v${liveVersion}` : ""}`, ...(teachLive ? { label: `Teach Laya v${liveVersion}`, act: () => void distill(g.id, liveVersion) } : live && d.active ? { label: "Train for real time", act: () => dialog(true) } : {}) },
    ];
    return (
        <Card>
            <CardHeader><CardTitle className="font-medium">What is done, what is next</CardTitle></CardHeader>
            <CardContent><ul className="flex flex-col divide-y">{steps.map((s) => (
                <li key={s.text} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted", s.done && "bg-primary text-primary-foreground")}>{s.done && <CheckIcon className="size-3.5" strokeWidth={3} />}</span>
                    <span className="flex min-w-0 flex-1 flex-col"><span className="text-sm font-medium">{s.text}</span><span className="text-[0.8rem] text-muted-foreground">{s.why}</span></span>
                    {s.label && <Button size="sm" variant="secondary" disabled={busy} onClick={s.act}><GraduationCapIcon data-icon="inline-start" className="text-primary" />{s.label}</Button>}
                </li>))}</ul></CardContent>
        </Card>
    );
}

function Overview({ g, d, mine }: { g: Game; d: Detail; mine: Run | null }) {
    const keys: string[] = [...new Set((d.active?.actions ?? []).flatMap((a) => (a.click || a.clickOn ? ["Click"] : a.keys ?? [])))].slice(0, 8);
    return (
        <div className="flex flex-col gap-5">
            {mine && <><Episodes run={mine} /><Log run={mine} /></>}
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                <Scores g={g} d={d} />
                <Ready g={g} d={d} />
                <Card className="lg:col-span-2">
                    <CardHeader><CardTitle className="font-medium">How it is played</CardTitle>{d.game.credits && <CardDescription>{d.game.credits}</CardDescription>}</CardHeader>
                    <CardContent className="flex flex-col gap-5">
                        <p className="max-w-[80ch] leading-relaxed text-muted-foreground">{d.game.goal || "Nobody wrote it. The trainer writes it at the first training."}</p>
                        <div className="flex flex-wrap items-center gap-2">{keys.map((k) => <kbd key={k} className="rounded-md border bg-muted px-2.5 py-1 font-sans text-xs font-medium">{k}</kbd>)}{/^https?:/.test(d.game.url) && <a href={d.game.url} target="_blank" rel="noreferrer" className="ml-auto rounded-md text-sm text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">Open the game's page</a>}</div>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}

function Faults({ g, item, mine }: { g: Game; item?: string; mine: Run | null }) {
    const runs = useStore((s) => s.runs);
    const run: Run | undefined = mine?.kind === "test" && mine.edge?.results.length ? mine : testOf(runs, g.id);
    if (!run) {
        return <Card><Empty className="py-16"><EmptyHeader><EmptyTitle>Not tested yet</EmptyTitle><EmptyDescription>A test works out the edge cases of the game, tries each one, looks at the pictures and films the faults.</EmptyDescription></EmptyHeader><EmptyContent><Button onClick={() => set({ dialog: { name: "test", game: g.id } })}><BugIcon data-icon="inline-start" />Test {g.name}</Button></EmptyContent></Empty></Card>;
    }
    return <div className="flex flex-col gap-4"><p className="flex items-center gap-2.5 text-sm text-foreground/75">{run.status === "running" ? <><Spinner />The test is still on. Cases appear here as they are judged.</> : `From the test of ${dayTime(run.startedAt)}`}</p><Report run={run} item={item} onItem={(id) => go({ page: "game", id: g.id, tab: "faults", item: id })} /></div>;
}

export function GamePage({ id, tab, item }: { id: string; tab: string; item?: string }) {
    const g = useStore((s) => s.games.find((x) => x.id === id));
    const d = useStore((s) => s.details[id]);
    const runs = useStore((s) => s.runs);
    const mine = useMine(id);
    const below = useRef<HTMLDivElement>(null);
    useEffect(() => { if (g) { loadDetail(id).catch(complain); } }, [id, Boolean(g)]);
    const ready: boolean = Boolean(d);
    // Opened at one of its parts: the page begins there.
    useEffect(() => { if (ready && get().route.tab !== "overview") { below.current?.scrollIntoView({ block: "start" }); } }, [ready]);
    const own: Run[] = runs.filter((r) => r.gameId === id);
    const shown: Run | undefined = tab === "runs" && item ? own.find((r) => r.id === item) : undefined;
    if (!g) {
        if (shown) {
            return <><h1 className="text-[1.6rem] leading-tight font-medium tracking-tight">{shown.gameName}</h1><p className="-mt-5 text-sm text-foreground/75">This game is no longer in your library</p><RunView run={shown} label="points" /></>;
        }
        return <p className="py-24 text-center text-muted-foreground">There is no game called {id} in your library.</p>;
    }
    const best: number | undefined = bestOf(g, runs);
    const n: number = faults(testOf(runs, id)?.edge?.results ?? []).length;
    const tabs: Array<[string, string, number]> = [["overview", "Overview", 0], ["versions", "Versions", d?.profiles.length ?? 0], ["faults", "Faults", n], ["runs", "Runs", own.length]];
    return (
        <>
            <div className="flex flex-col gap-1">
                <h1 className="text-[1.6rem] leading-tight font-medium tracking-tight">{g.name}</h1>
                <p className="text-sm text-foreground/75 tabular-nums">{!g.activeVersion ? "Added, not trained yet" : best === undefined ? "Not scored yet" : `Best ${score(g.scoreLabel, best)}`}{g.activeVersion ? `, version ${g.activeVersion} in use` : ""}{!isTrained(g) && g.activeVersion ? ", not trained" : ""}</p>
            </div>
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20.5rem]">
                <Stage g={g} />
                {mine ? <Running g={g} run={mine} /> : d ? <Setup g={g} d={d} /> : <Card className="h-full"><Loading className="m-auto">Loading</Loading></Card>}
            </div>
            <div ref={below} className="scroll-mt-4">
                <Tabs value={tab} onValueChange={(v) => go({ page: "game", id, tab: String(v) })} className="gap-5">
                    <TabsList className="max-w-full justify-start overflow-x-auto [scrollbar-width:none]">{tabs.map(([key, name, count]) => <TabsTrigger key={key} value={key} className="flex-none px-3.5">{name}{count > 0 && <span className="text-xs tabular-nums opacity-65">{count}</span>}</TabsTrigger>)}</TabsList>
                    {d && <>
                        <TabsContent value="overview"><Overview g={g} d={d} mine={mine} /></TabsContent>
                        <TabsContent value="versions"><Versions d={d} item={item} /></TabsContent>
                        <TabsContent value="faults"><Faults g={g} item={item} mine={mine} /></TabsContent>
                        <TabsContent value="runs">{shown ? <RunView run={shown} label={g.scoreLabel} /> : <RunsTable list={own} />}</TabsContent>
                    </>}
                </Tabs>
            </div>
        </>
    );
}
