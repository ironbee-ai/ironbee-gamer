import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fileOf, type Check, type Episode, type Run } from "@/lib/api";
import { dayTime, endOf, howEnded, KIND, num, resultOf } from "@/lib/format";
import { engineName } from "@/lib/play";
import { go } from "@/lib/route";
import { Report } from "@/parts/report";

const scores = (c: Check): string => Object.keys(c.played).map((s) => `seed ${s}: ${num(c.played[s])}${c.slow?.[s] !== undefined ? ` (${num(c.slow[s])} when slow)` : ""}${c.rules?.[s] !== undefined ? `, rules ${num(c.rules[s])}` : ""}`).join("; ");
/** A checked training in a few lines: before, after, what came of it and what was done. */
function Checked({ of }: { of: NonNullable<Run["improve"]> }) {
    const rows: Array<[string, string]> = [
        ...(of.before ? [[`Before, v${of.before.version}`, `${scores(of.before)}. ${of.before.verdict === "nothing" ? "Nothing played worse, so it trained for a higher score." : `To fix: ${of.before.verdict === "rules" ? "the rules" : engineName(of.engine)}.`}`] as [string, string]] : []),
        ...(of.after ? [[`After, v${of.after.version}`, scores(of.after)] as [string, string]] : []),
        ...(of.outcome ? [["Outcome", [of.outcome, ...(of.done ?? [])].join("; ")] as [string, string]] : []),
    ];
    return <dl className="flex flex-col gap-3 text-sm">{rows.map(([k, v]) => <div key={k} className="grid gap-1 sm:grid-cols-[9rem_1fr]"><dt className="text-muted-foreground">{k}</dt><dd className="leading-relaxed">{v}</dd></div>)}</dl>;
}

export function Log({ run }: { run: Run }) {
    const ref = useRef<HTMLPreElement>(null);
    const lines: string[] = [...(run.log ?? []).map((l) => l.replace(/^\s*— /, "").replace(/ — /g, ": ")), ...(run.status === "failed" && run.error ? [run.error] : [])];
    const end = useRef(true);
    useEffect(() => { if (ref.current && end.current) { ref.current.scrollTop = ref.current.scrollHeight; } }, [lines.length]);
    if (!lines.length) {
        return null;
    }
    return (
        <Card>
            <CardHeader><CardTitle className="font-medium">What it did</CardTitle></CardHeader>
            <CardContent><pre ref={ref} tabIndex={0} onScroll={(e) => { const t = e.currentTarget; end.current = t.scrollHeight - t.scrollTop - t.clientHeight < 24; }} className="max-h-80 overflow-auto rounded-md font-sans text-[0.83rem] leading-relaxed whitespace-pre-wrap text-foreground/80 outline-none [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-ring">{lines.join("\n")}</pre></CardContent>
        </Card>
    );
}

export function Episodes({ run }: { run: Run }) {
    if (!run.episodes.length) {
        return null;
    }
    const shot = (e: Episode): string | undefined => e.endScreenshot && fileOf(run.id, e.endScreenshot);
    return (
        <Card className="gap-0 py-0">
            <Table>
                <TableHeader><TableRow className="hover:bg-transparent"><TableHead className="h-12 pl-5">Game</TableHead><TableHead className="text-right">Score</TableHead><TableHead className="text-right">Time</TableHead><TableHead className="text-right">Decisions</TableHead><TableHead className="text-right">Per decision</TableHead><TableHead className="pl-8">Most used</TableHead><TableHead className="pr-5">Ended</TableHead></TableRow></TableHeader>
                <TableBody>{run.episodes.map((e, i) => (
                    <TableRow key={i}>
                        <TableCell className="py-3 pl-5"><span className="flex items-center gap-3">{shot(e) && <a href={shot(e)} target="_blank" rel="noreferrer" aria-label={`End of game ${e.episode}`} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"><img src={shot(e)} alt="" loading="lazy" className="pic h-9 w-16" /></a>}<span className="font-medium">{e.episode}</span>{e.seed !== undefined && <span className="text-[0.8rem] text-muted-foreground tabular-nums">seed {e.seed}</span>}</span></TableCell>
                        <TableCell className="text-right font-medium tabular-nums">{num(e.score)}</TableCell>
                        <TableCell className="text-right tabular-nums">{num(e.gameSeconds)} s</TableCell>
                        <TableCell className="text-right tabular-nums">{num(e.decisions)}</TableCell>
                        <TableCell className="text-right tabular-nums">{e.engineMedianMs === undefined || e.engineMedianMs < 1 ? "under 1 ms" : `${num(e.engineMedianMs)} ms`}</TableCell>
                        <TableCell className="pl-8 text-muted-foreground">{Object.entries(e.actionCounts).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${num(n)}`).join(", ")}</TableCell>
                        <TableCell className="pr-5 text-muted-foreground">{endOf(e)}</TableCell>
                    </TableRow>
                ))}</TableBody>
            </Table>
        </Card>
    );
}

/** One run that was kept. */
export function RunView({ run, label }: { run: Run; label: string }) {
    const [item, setItem] = useState<string>();
    const facts: Array<[string, string]> = [["Result", resultOf(run, label)], ["By", engineName(run.engine)], ...(run.version ? [["Version", `v${run.version}`] as [string, string]] : []), ["Ended", howEnded(run)], ["Started", dayTime(run.startedAt)]];
    return (
        <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
                <Button variant="secondary" size="sm" onClick={() => go({ page: "game", id: run.gameId, tab: "runs" })}><ArrowLeftIcon data-icon="inline-start" />All runs</Button>
                <h2 className="text-lg font-medium">{KIND[run.kind]}</h2>
                <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">{facts.map(([k, v]) => <div key={k} className="flex gap-2"><dt className="text-muted-foreground">{k}</dt><dd className="font-medium tabular-nums">{v}</dd></div>)}</dl>
            </div>
            {run.status === "failed" && run.error && <p role="alert" className="rounded-md bg-card p-4 text-sm text-destructive ring-1 ring-border">{run.error}</p>}
            {run.video && <video src={`/api/runs/${encodeURIComponent(run.id)}/video`} controls playsInline preload="metadata" aria-label="Recording of this run" className="max-h-[32rem] w-full rounded-md bg-black/60 ring-1 ring-border" />}
            {!!run.edge?.results.length && <Report run={run} item={item} onItem={setItem} />}
            {run.improve && <Card><CardHeader><CardTitle className="font-medium">Checked by playing</CardTitle></CardHeader><CardContent><Checked of={run.improve} /></CardContent></Card>}
            <Episodes run={run} />
            <Log run={run} />
        </div>
    );
}
