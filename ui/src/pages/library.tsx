import { useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Game, Run } from "@/lib/api";
import { isOwn, isTrained, testOf } from "@/lib/format";
import { useStore } from "@/lib/store";
import { GameCard } from "@/parts/game-card";
import { PageTitle } from "@/parts/shell";

const FILTERS: Array<{ id: string; name: string; keep: (g: Game, runs: Run[]) => boolean }> = [
    { id: "all", name: "All", keep: () => true },
    { id: "trained", name: "Trained", keep: isTrained },
    { id: "tested", name: "Tested", keep: (g, runs) => Boolean(testOf(runs, g.id)) },
    { id: "mine", name: "Added by you", keep: isOwn },
];

export function Library() {
    const games = useStore((s) => s.games);
    const runs = useStore((s) => s.runs);
    const [filter, setFilter] = useState("all");
    const list: Game[] = games.filter((g) => FILTERS.find((f) => f.id === filter)!.keep(g, runs));
    return (
        <>
            <PageTitle title="Library" note={`${games.length} games`}>
                <Tabs value={filter} onValueChange={(v) => setFilter(String(v))} className="max-w-full overflow-x-auto [scrollbar-width:none]"><TabsList aria-label="Show">{FILTERS.map((f) => <TabsTrigger key={f.id} value={f.id}>{f.name}<span className="text-xs tabular-nums opacity-65">{games.filter((g) => f.keep(g, runs)).length}</span></TabsTrigger>)}</TabsList></Tabs>
            </PageTitle>
            {list.length ? <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">{list.map((g) => <GameCard key={g.id} g={g} />)}</div> : <p className="py-20 text-center text-muted-foreground">No game here yet.</p>}
        </>
    );
}
