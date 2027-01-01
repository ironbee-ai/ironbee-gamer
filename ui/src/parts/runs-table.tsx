import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { coverOf, type Run } from "@/lib/api";
import { dayTime, howEnded, KIND, labelOf, resultOf } from "@/lib/format";
import { engineName } from "@/lib/play";
import { go, href, type Route } from "@/lib/route";
import { get, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Cover } from "@/parts/cover";

export function RunsTable({ list, withGame }: { list: Run[]; withGame?: boolean }) {
    useStore((s) => s.games);
    const to = (r: Run): Route => ({ page: "game", id: r.gameId, tab: "runs", item: r.id });
    if (!list.length) {
        return <Card><p className="px-5 py-10 text-center text-muted-foreground">Nothing has run yet.</p></Card>;
    }
    return (
        <Card className="py-0">
            <Table>
                <TableHeader><TableRow className="hover:bg-transparent">{withGame && <TableHead className="h-12 pl-5">Game</TableHead>}<TableHead className={cn("h-12", !withGame && "pl-5")}>What</TableHead><TableHead>By</TableHead><TableHead>Version</TableHead><TableHead className="text-right">Result</TableHead><TableHead className="pl-10">Ended</TableHead><TableHead className="pr-5 text-right">When</TableHead></TableRow></TableHeader>
                <TableBody>
                    {list.map((r) => (
                        <TableRow key={r.id} className="cursor-pointer" onClick={() => go(to(r))}>
                            {withGame && <TableCell className="py-3 pl-5"><span className="flex items-center gap-3 font-medium">{get().games.some((g) => g.id === r.gameId) ? <Cover src={coverOf(r.gameId)} alt="" loading="lazy" className="pic size-10" /> : <span className="size-10 rounded-md bg-muted" />}<span className="max-w-48 truncate">{r.gameName}</span></span></TableCell>}
                            <TableCell className={cn("py-3.5", !withGame && "pl-5 font-medium")}><a href={href(to(r))} onClick={(e) => e.stopPropagation()} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">{KIND[r.kind]}</a></TableCell>
                            <TableCell>{engineName(r.engine)}</TableCell>
                            <TableCell className="tabular-nums">{r.version ? `v${r.version}` : ""}</TableCell>
                            <TableCell className="max-w-64 truncate text-right font-medium tabular-nums">{r.status === "running" ? <span className="flex items-center justify-end gap-2"><Spinner />Running</span> : resultOf(r, labelOf(get(), r.gameId))}</TableCell>
                            <TableCell className="pl-10 text-muted-foreground">{r.status === "running" ? "" : howEnded(r)}</TableCell>
                            <TableCell className="pr-5 text-right text-muted-foreground tabular-nums">{dayTime(r.startedAt)}</TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </Card>
    );
}
