import { PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { coverOf, fileOf, wideOf, type Case, type Game, type Run } from "@/lib/api";
import { cameToSomething, day, faults, gain, num, plural, resultOf, SEVERITY, shotOf, sorted, testOf, times, unit, when, worst } from "@/lib/format";
import { go, href } from "@/lib/route";
import { play, useStore } from "@/lib/store";
import { GameCard } from "@/parts/game-card";
import { Severity } from "@/parts/severity";
import { Section } from "@/parts/shell";

const pageOf = (r: Run): string => href({ page: "game", id: r.gameId, tab: r.kind === "test" ? "faults" : "runs", item: r.kind === "test" ? undefined : r.id });

function Hero({ g }: { g: Game }) {
    const test = useStore((s) => testOf(s.runs, g.id));
    const starting = useStore((s) => s.starting === g.id);
    const n: number = faults(test?.edge?.results ?? []).length;
    return (
        <section className="relative flex min-h-[360px] flex-col justify-end overflow-hidden rounded-md ring-1 ring-border">
            <img src={wideOf(g.id)} alt="" className="absolute inset-0 size-full object-cover object-bottom" />
            <div className="scrim absolute inset-0" />
            <div className="relative flex max-w-md flex-col gap-5 p-8 text-white">
                <div className="flex flex-col gap-2">
                    <p className="text-sm font-medium text-white/85">{test ? `Tested ${when(test.startedAt)}, ${n ? `${plural(n, "fault")} found` : "no faults found"}` : g.best !== undefined ? `Best ${num(g.best)} ${unit(g.scoreLabel)}` : "Not played yet"}</p>
                    <h1 className="text-[2.6rem] leading-[1.05] font-semibold tracking-tight max-[1420px]:max-w-56">{g.name}</h1>
                </div>
                <div className="flex flex-wrap gap-3">
                    <Button size="lg" busy={starting} onClick={() => void play(g.id)}><PlayIcon data-icon="inline-start" className="fill-current" />Play</Button>
                    <Button size="lg" className="bg-black/55 text-white hover:bg-black/75" onClick={() => go({ page: "game", id: g.id, tab: n ? "faults" : undefined })}>{n ? "See the faults" : "Open"}</Button>
                </div>
            </div>
        </section>
    );
}

function Latest({ runs }: { runs: Run[] }) {
    const games = useStore((s) => s.games);
    const label = (r: Run): string => games.find((g) => g.id === r.gameId)?.scoreLabel ?? "points";
    return (
        <Card className="gap-2">
            <CardHeader>
                <CardTitle className="font-medium">Latest runs</CardTitle>
                <CardAction><Button variant="ghost" size="sm" className="-my-1 -mr-2 text-primary" onClick={() => go({ page: "activity" })}>See all</Button></CardAction>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col justify-between px-3">
                {runs.slice(0, 5).map((r) => (
                    <a key={r.id} href={pageOf(r)} className="flex items-center gap-3 rounded-md p-2 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                        {games.some((g) => g.id === r.gameId) ? <img src={coverOf(r.gameId)} alt="" className="pic size-10" /> : <span className="size-10 rounded-md bg-muted" />}
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate font-medium">{r.gameName}</span>
                            <span className="truncate text-[0.8rem] text-muted-foreground tabular-nums">{r.status === "running" ? r.phase : resultOf(r, label(r))}</span>
                        </span>
                        <span className="text-xs text-muted-foreground tabular-nums">{day(r.startedAt)}</span>
                    </a>
                ))}
                {!runs.length && <p className="m-auto px-4 py-10 text-center text-muted-foreground">What you play, train and test is listed here.</p>}
            </CardContent>
        </Card>
    );
}

function Gains({ games }: { games: Game[] }) {
    return (
        <Card>
            <CardHeader><CardTitle className="font-medium">Better after training</CardTitle><CardDescription>The best version against the first</CardDescription></CardHeader>
            <CardContent className="flex flex-1 flex-col justify-between px-3">
                {games.map((g) => (
                    <a key={g.id} href={href({ page: "game", id: g.id, tab: "versions" })} className="flex items-center gap-4 rounded-md p-2 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                        <img src={coverOf(g.id)} alt="" loading="lazy" className="pic h-14 w-[5.6rem] shrink-0" />
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate font-medium">{g.name}</span>
                            <span className="truncate text-[0.8rem] text-muted-foreground tabular-nums">{num(g.first!)} to {num(g.best!)} {unit(g.scoreLabel)}</span>
                        </span>
                        <span className="text-xl font-semibold tracking-tight text-primary tabular-nums">{times(gain(g))}</span>
                    </a>
                ))}
            </CardContent>
        </Card>
    );
}

function Faults({ list }: { list: Array<{ run: Run; c: Case }> }) {
    return (
        <Card>
            <CardHeader><CardTitle className="font-medium">Faults found in games</CardTitle><CardDescription>From the last tests</CardDescription></CardHeader>
            <CardContent className="grid gap-x-4 gap-y-5 sm:grid-cols-2">
                {list.map(({ run, c }) => {
                    const shot: string | undefined = shotOf(c, c.findings[0]);
                    return (
                        <a key={run.id + c.id} href={href({ page: "game", id: run.gameId, tab: "faults", item: c.id })} className="group flex flex-col gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            <span className="aspect-video overflow-hidden rounded-md bg-muted">{shot && <img src={fileOf(run.id, shot)} alt="" loading="lazy" className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />}</span>
                            <span className="line-clamp-1 font-medium">{c.title}</span>
                            <span className="-mt-1 flex items-center justify-between text-[0.8rem] text-muted-foreground">{run.gameName}<Severity w={worst(c)} name={SEVERITY[worst(c)]} /></span>
                        </a>
                    );
                })}
            </CardContent>
        </Card>
    );
}

export function Home() {
    const games = useStore((s) => s.games);
    const runs = useStore((s) => s.runs);
    if (!games.length) {
        return <p className="py-24 text-center text-muted-foreground">Your library is empty. Add a game to begin.</p>;
    }
    const known = (id: string): Game | undefined => games.find((g) => g.id === id);
    const recent: Game[] = [...new Set([...runs.map((r) => r.gameId), ...games.map((g) => g.id)])].map(known).filter((g): g is Game => Boolean(g));
    // On top: the last tested game that has a wide picture, else one that has, else the last one played.
    const top: Game = recent.find((g) => g.wide && testOf(runs, g.id)) ?? recent.find((g) => g.wide) ?? recent[0];
    const picks: Game[] = [...recent.filter((g) => g !== top)].sort((a, b) => Number(testOf(runs, b.id) !== undefined) - Number(testOf(runs, a.id) !== undefined)).slice(0, 5);
    const gains: Game[] = games.filter((g) => gain(g) > 1.05).sort((a, b) => gain(b) - gain(a)).slice(0, 5);
    // Two faults of each game tested last, so one game does not fill the card.
    const tested: Run[] = recent.map((g) => testOf(runs, g.id)).filter((r): r is Run => Boolean(r)).slice(0, 4);
    const found = tested.flatMap((run) => faults(sorted(run.edge!.results)).slice(0, tested.length > 1 ? 2 : 4).map((c) => ({ run, c }))).sort((a, b) => worst(a.c) - worst(b.c)).slice(0, 4);
    return (
        <>
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]"><Hero g={top} /><Latest runs={runs.filter(cameToSomething)} /></div>
            <Section title="Your games" more={{ page: "library" }}>
                <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">{picks.map((g) => <GameCard key={g.id} g={g} />)}</div>
            </Section>
            {(gains.length > 0 || found.length > 0) && <div className={gains.length && found.length ? "grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]" : "grid gap-5"}>
                {gains.length > 0 && <Gains games={gains} />}
                {found.length > 0 && <Faults list={found} />}
            </div>}
        </>
    );
}
