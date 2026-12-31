import { PlayIcon, SquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { coverOf, type Game } from "@/lib/api";
import { bestOf, faults, gain, plural, score, standing, testOf, times, type Standing } from "@/lib/format";
import { href } from "@/lib/route";
import { play, stop, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Cover } from "@/parts/cover";

/** The colour says how the game stands: red serious faults, orange smaller ones, green trained, grey not trained yet. */
const TINT: Record<Standing, string> = { serious: "tint-serious", medium: "tint-medium", good: "tint-good", new: "tint-new" };

export function GameCard({ g }: { g: Game }) {
    const runs = useStore((s) => s.runs);
    const on = useStore((s) => s.run?.status === "running" && s.run.gameId === g.id);
    const starting = useStore((s) => s.starting === g.id);
    const state: Standing = standing(g, runs), up: number = gain(g), best: number | undefined = bestOf(g, runs), n: number = faults(testOf(runs, g.id)?.edge?.results ?? []).length;
    return (
        <article className={cn("group relative flex flex-col gap-3 rounded-md p-3 transition-[filter] hover:brightness-115", TINT[state])}>
            <div className="flex h-8 items-center justify-between gap-2">
                <a href={href({ page: "game", id: g.id })} className="truncate text-[0.95rem] font-medium outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{g.name}</a>
                <Button size="icon-sm" busy={starting} aria-label={on ? `Stop ${g.name}` : `Play ${g.name}`} onClick={() => (on ? stop() : void play(g.id))} className="z-10 -mr-0.5 bg-white/12 text-foreground group-hover:bg-primary group-hover:text-primary-foreground hover:bg-primary hover:text-primary-foreground focus-visible:bg-primary focus-visible:text-primary-foreground">
                    {on ? <SquareIcon data-icon="only" className="fill-current" /> : <PlayIcon data-icon="only" className="fill-current" />}
                </Button>
            </div>
            <div className="relative aspect-[16/10]">
                <Cover src={coverOf(g.id)} alt="" loading="lazy" decoding="async" className="pic size-full bg-black/40" />
                <span className={cn("absolute bottom-2 left-1/2 flex items-center gap-1.5 -translate-x-1/2 rounded-sm px-1.5 py-0.5 text-xs font-medium whitespace-nowrap", state === "new" ? "bg-black text-white" : "bg-white text-black ring-1 ring-black/25")}>{on ? <><Spinner className="size-3 text-current" />Running now</> : n ? plural(n, "fault") : state === "good" ? "Trained" : g.activeVersion ? "Not trained" : "New"}</span>
            </div>
            <div className="flex flex-col gap-0.5 text-center text-[0.82rem] tabular-nums">
                <p className="truncate">{best === undefined ? "No score yet" : `Best ${score(g.scoreLabel, best)}`}</p>
                <p className="truncate text-xs text-foreground/65">{up > 1.05 ? `${times(up)} better after training` : g.activeVersion ? `Version ${g.activeVersion}` : "Train it first"}</p>
            </div>
        </article>
    );
}
