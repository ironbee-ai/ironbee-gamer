import { useEffect, useRef, useState } from "react";
import { CheckIcon, CircleHelpIcon, CrosshairIcon, MinusIcon, PlayIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fileOf, type Case, type Clip, type Finding, type Run, type Shot, type Verdict } from "@/lib/api";
import { faults, SEVERITY, shotOf, sorted, VERDICT, weight, worst } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Severity } from "@/parts/severity";
import { SpotMark, SpotPicture } from "@/parts/spot";

const FACES: Record<Verdict, { icon: typeof XIcon; tone: string }> = {
    bug: { icon: XIcon, tone: "bg-destructive/15 text-destructive" }, ok: { icon: CheckIcon, tone: "bg-muted text-foreground" }, unclear: { icon: CircleHelpIcon, tone: "bg-muted text-muted-foreground" },
    missed: { icon: MinusIcon, tone: "bg-muted text-muted-foreground" }, failed: { icon: MinusIcon, tone: "bg-muted text-muted-foreground" }, impossible: { icon: MinusIcon, tone: "bg-muted text-muted-foreground" },
};
const Mark = ({ v }: { v: Verdict }) => { const { icon: Icon, tone } = FACES[v]; return <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-sm", tone)}><Icon className="size-3.5" strokeWidth={2.5} aria-hidden="true" /></span>; };

/** Around the moment it shows, a fault's video runs slowly, and all but stands on its frame, the place marked. In the game's seconds from the moment. */
const SLOW_FROM = -0.8, HOLD_FROM = -0.01, HOLD_TO = 0.08, SLOW_TO = 0.5;
const speedAt = (from: number): number => (from < SLOW_FROM || from > SLOW_TO ? 1 : from >= HOLD_FROM && from <= HOLD_TO ? 0.0625 : 0.3);

/** The seconds of a fault. A recording kept whole (no ffmpeg) shows only its part, at the game's own speed. */
function FaultVideo({ run, clip, poster, title }: { run: string; clip: Clip; poster?: string; title: string }) {
    const ref = useRef<HTMLVideoElement>(null);
    const [slow, setSlow] = useState(false);
    const [ratio, setRatio] = useState(0);
    const [held, setHeld] = useState(false);
    const part = clip.part;
    const base: number = part ? (part.to - part.from) / clip.seconds : 1;
    const at = (second: number): number => (part ? part.from + second * base : second);
    useEffect(() => {
        let next = 0;
        const look = (): void => {
            const v = ref.current;
            if (v) {
                const from: number = (v.currentTime - (part?.from ?? 0)) / base - clip.momentAt;
                const speed: number = Math.min(speedAt(from), slow ? 0.4 : 1) * base;
                if (v.playbackRate !== Math.max(0.0625, speed)) { v.playbackRate = Math.max(0.0625, speed); }
                setHeld(from >= HOLD_FROM && from <= HOLD_TO);
                if (part && v.currentTime >= part.to) { v.currentTime = part.from; }
            }
            next = requestAnimationFrame(look);
        };
        next = requestAnimationFrame(look);
        return () => cancelAnimationFrame(next);
    }, [base, clip.momentAt, part, slow]);
    return (
        <figure className="flex flex-col">
            <div className="relative">
                <video ref={ref} src={fileOf(run, clip.file)} poster={poster} autoPlay muted playsInline loop={!part} controls={!part} aria-label={`How it happens: ${title}`} className="aspect-video w-full bg-black object-contain"
                    onLoadedMetadata={(e) => { e.currentTarget.currentTime = at(0); setRatio(e.currentTarget.videoWidth / e.currentTarget.videoHeight); }} />
                {clip.spot && <SpotMark spot={clip.spot} ratio={ratio} shown={held} />}
            </div>
            <figcaption className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4 text-[0.8rem] text-muted-foreground">
                <span>{clip.seconds.toFixed(0)} seconds, slows down where it happens{clip.later ? ". Filmed on a new try of the same case" : ""}</span>
                <span className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => { const v = ref.current; if (v) { v.currentTime = at(Math.max(0, clip.momentAt - 0.6)); void v.play(); } }}><PlayIcon data-icon="inline-start" className="fill-current" />Show the moment</Button>
                    <Button size="sm" variant={slow ? "default" : "secondary"} aria-pressed={slow} onClick={() => setSlow(!slow)}>Slow</Button>
                </span>
            </figcaption>
        </figure>
    );
}

function CaseView({ run, c }: { run: Run; c: Case }) {
    const [i, setI] = useState(0);
    const f: Finding | undefined = c.findings[i];
    const [picked, setPicked] = useState<string | null>(null);
    const shot: string | undefined = picked ?? shotOf(c, f);
    const named: Shot | undefined = c.shots.find((s) => s.file === shot);
    return (
        <Card className="gap-0 self-start py-0 lg:sticky lg:top-0">
            {f?.clip && !picked ? <FaultVideo key={f.clip.file} run={run.id} clip={f.clip} poster={shot && fileOf(run.id, shot)} title={f.what} /> : shot && <SpotPicture key={shot} src={fileOf(run.id, shot)} alt={named?.label ?? c.title} spot={shot === f?.shot ? f?.spot : undefined} />}
            <CardContent className="flex flex-col gap-5 py-5">
                {(c.shots.length > 1 || f?.clip) && (
                    <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:thin]" role="group" aria-label="Video and pictures">
                        {f?.clip && <button type="button" aria-pressed={!picked} onClick={() => setPicked(null)} className="flex h-11 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[0.8rem] font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary"><PlayIcon className="size-3.5 fill-current" />Video</button>}
                        {f?.shot && f.spot?.box && <button type="button" aria-pressed={shot === f.shot && (!!picked || !f.clip)} onClick={() => setPicked(f.shot ?? null)} className="flex h-11 shrink-0 items-center gap-1.5 rounded-md border px-3 text-[0.8rem] font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary"><CrosshairIcon className="size-3.5" />Where it is</button>}
                        {c.shots.map((s) => <button key={s.file} type="button" title={s.label} aria-label={`Picture: ${s.label}`} aria-pressed={s.file === (f?.clip ? picked : shot)} onClick={() => setPicked(s.file)} className="h-11 w-[4.75rem] shrink-0 overflow-hidden rounded-md border outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary"><img src={fileOf(run.id, s.file)} alt="" loading="lazy" className="size-full object-cover" /></button>)}
                    </div>
                )}
                <div className="flex flex-col gap-2">
                    <span className="flex items-center gap-2 text-sm text-muted-foreground"><Mark v={c.verdict} />{VERDICT[c.verdict]}{f && `, ${SEVERITY[weight(f)].toLowerCase()}`}{f?.again === true && ", seen twice"}{f?.again === false && ", seen once, not the second time"}</span>
                    <h3 className="text-xl leading-snug font-semibold tracking-tight">{c.title}</h3>
                </div>
                {c.findings.length > 1 && <Tabs value={String(i)} onValueChange={(v) => { setI(Number(v)); setPicked(null); }}><TabsList className="h-auto flex-wrap justify-start">{c.findings.map((_, k) => <TabsTrigger key={k} value={String(k)} className="h-8 flex-none">Fault {k + 1}</TabsTrigger>)}</TabsList></Tabs>}
                <div className="grid gap-5 text-[0.925rem] leading-relaxed xl:grid-cols-2">
                    <div className="flex flex-col gap-1"><h4 className="font-medium">What happens</h4><p className="text-muted-foreground">{f?.what ?? (c.seen || "Nothing out of the ordinary.")}</p></div>
                    <div className="flex flex-col gap-1"><h4 className="font-medium">What should happen</h4><p className="text-muted-foreground">{f?.expected || c.expected}</p></div>
                </div>
                <div className="flex flex-col gap-1 border-t pt-4 text-[0.85rem] leading-relaxed text-muted-foreground"><p><span className="font-medium text-foreground">How it was tried.</span> {c.how}</p>{f && !f.clip && run.status !== "running" && <p>This fault has no video: it did not show again when it was filmed, or the test was made before videos.</p>}</div>
            </CardContent>
        </Card>
    );
}

/** The cases of a test: its faults first, each with its video and pictures. */
export function Report({ run, item, onItem }: { run: Run; item?: string; onItem: (id: string) => void }) {
    const all: Case[] = sorted(run.edge?.results ?? []);
    const bugs: Case[] = faults(all);
    const [show, setShow] = useState<"bug" | "all" | null>(null);
    const showing: "bug" | "all" = show ?? (bugs.length ? "bug" : "all");
    const list: Case[] = showing === "bug" ? bugs : all;
    const c: Case | undefined = all.find((x) => x.id === item) ?? list[0];
    const passed: number = all.filter((x) => x.verdict === "ok").length;
    const groups: Array<[string, number]> = [["Faults", bugs.length], ["Passed", passed], ["Unclear or not reached", all.length - bugs.length - passed]];
    return (
        <div className="flex flex-col gap-5">
            <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
                <Card className="gap-4 self-start pb-2">
                    <CardHeader className="gap-4">
                        <div className="flex gap-8">{groups.map(([name, n]) => <p key={name} className="flex flex-col"><span className="text-2xl font-semibold tabular-nums">{n}</span><span className="text-[0.8rem] text-muted-foreground">{name}</span></p>)}</div>
                        <Tabs value={showing} onValueChange={(v) => setShow(v as "bug" | "all")}><TabsList aria-label="Which cases"><TabsTrigger value="bug">Faults</TabsTrigger><TabsTrigger value="all">All {all.length} cases</TabsTrigger></TabsList></Tabs>
                    </CardHeader>
                    <CardContent className="px-2">
                        {!list.length && <p className="px-2 py-6 text-muted-foreground">No faults were found.</p>}
                        <ul className="flex flex-col">
                            {list.map((x) => {
                                const shot: string | undefined = shotOf(x, x.findings[0]);
                                return (
                                    <li key={x.id}><button type="button" onClick={() => onItem(x.id)} aria-current={x.id === c?.id || undefined} className="flex w-full items-center gap-3 rounded-md p-2 pr-3 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring aria-current:bg-accent">
                                        <span className="relative h-11 w-[4.75rem] shrink-0 overflow-hidden rounded-md bg-muted">{shot && <img src={fileOf(run.id, shot)} alt="" loading="lazy" className="size-full object-cover" />}{x.findings.some((f) => f.clip) && <span className="absolute right-1 bottom-1 flex size-4 items-center justify-center rounded-sm bg-black/80" title="Has a video"><PlayIcon className="size-2.5 fill-white text-white" /></span>}</span>
                                        <span className="line-clamp-2 flex-1 leading-snug">{x.title}</span>
                                        {showing === "all" ? <Mark v={x.verdict} /> : <Severity w={worst(x)} name={SEVERITY[worst(x)]} />}
                                    </button></li>
                                );
                            })}
                        </ul>
                    </CardContent>
                </Card>
                {c && <CaseView key={c.id} run={run} c={c} />}
            </div>
            {!!run.edge?.untried.length && <details className="rounded-md bg-card p-5 text-sm ring-1 ring-border"><summary className="cursor-pointer font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">{run.edge.untried.length} more ideas it did not try</summary><ul className="mt-3 flex list-disc flex-col gap-1.5 pl-5 text-muted-foreground">{run.edge.untried.map((u) => <li key={u}>{u}</li>)}</ul></details>}
        </div>
    );
}
