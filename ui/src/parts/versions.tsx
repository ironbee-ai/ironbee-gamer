import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api, type Action, type Detail, type Profile, type Version } from "@/lib/api";
import { day, num } from "@/lib/format";
import { go } from "@/lib/route";
import { complain, useVersion } from "@/lib/store";
import { Loading } from "@/parts/working";

const pressed = (a: Action): string => (a.click || a.clickOn ? "Click" : a.keys?.length ? a.keys.join(" and ") : "No key");
const Code = ({ name, text }: { name: string; text: string }) => <details className="rounded-md border"><summary className="cursor-pointer px-4 py-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">{name}</summary><pre tabIndex={0} className="max-h-96 overflow-auto border-t bg-black/30 p-4 font-mono text-xs leading-relaxed [scrollbar-width:thin]">{text}</pre></details>;

function ProfileView({ id, version }: { id: string; version: number }) {
    const [p, setP] = useState<Profile | null>(null);
    useEffect(() => {
        let gone: boolean = false;
        setP(null);
        api<{ profile: Profile } | Profile>("GET", `/api/games/${id}/profiles/${version}`).then((r) => !gone && setP("profile" in r ? r.profile : r)).catch(complain);
        return () => { gone = true; };
    }, [id, version]);
    if (!p) {
        return <Loading className="justify-start">{`Reading version ${version}`}</Loading>;
    }
    return (
        <Card>
            <CardHeader><CardTitle className="font-medium">Version {version}</CardTitle><CardDescription>{p.decideOn === "tick" || p.tickMs ? `Decides every ${p.tickMs} ms of game time` : "Decides when the game changes"}{p.askWhen ? `, only when ${p.askWhen}` : ""}</CardDescription></CardHeader>
            <CardContent className="flex flex-col gap-5">
                <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
                    <div className="flex flex-col gap-2"><h3 className="font-medium">Its rules</h3><p className="max-h-80 overflow-y-auto leading-relaxed whitespace-pre-wrap text-muted-foreground [scrollbar-width:thin]" tabIndex={0}>{p.instructions}</p></div>
                    <div className="flex flex-col gap-2"><h3 className="font-medium">What it can do</h3><ul className="flex flex-col gap-2.5">{p.actions.map((a) => <li key={a.id} className="flex flex-col gap-0.5"><span className="flex items-center justify-between gap-3"><span>{a.id}</span><kbd className="rounded-md border bg-muted px-2 py-0.5 font-sans text-xs">{pressed(a)}</kbd></span><span className="text-[0.8rem] text-muted-foreground">{a.description}</span></li>)}</ul></div>
                </div>
                {p.teacher && <Code name="The rules as code" text={p.teacher} />}
                <Code name="How it reads the game" text={p.extractor} />
                {p.tests.length > 0 && <Code name={`${p.tests.length} mistakes it must not make again`} text={p.tests.map((t) => `${t.why ?? t.window}: ${t.expect}`).join("\n")} />}
            </CardContent>
        </Card>
    );
}

export function Versions({ d, item }: { d: Detail; item?: string }) {
    const list: Version[] = [...d.profiles].sort((a, b) => b.version - a.version);
    const best: number = Math.max(...list.map((v) => v.results?.mean ?? -Infinity));
    const chosen: number | undefined = list.find((v) => String(v.version) === item)?.version;
    const id: string = d.game.id;
    if (!list.length) {
        return <Card><p className="px-5 py-10 text-center text-muted-foreground">No version yet. The first training writes one.</p></Card>;
    }
    return (
        <div className="flex flex-col gap-5">
            <Card className="py-0">
                <Table>
                    <TableHeader><TableRow className="hover:bg-transparent"><TableHead className="h-12 w-32 pl-5">Version</TableHead><TableHead className="w-36 text-right">Average</TableHead><TableHead className="min-w-56 pl-8">What changed</TableHead><TableHead className="w-28">Made</TableHead><TableHead className="w-44 pr-5" /></TableRow></TableHeader>
                    <TableBody>
                        {list.map((v) => (
                            <TableRow key={v.version} data-state={v.version === chosen ? "selected" : undefined}>
                                <TableCell className="py-3.5 pl-5 font-medium">v{v.version}{list.length > 1 && v.results?.mean === best && <Badge className="ml-2">Best</Badge>}</TableCell>
                                <TableCell className="text-right tabular-nums">{v.results ? num(v.results.mean) : <span className="text-muted-foreground">not scored</span>}</TableCell>
                                <TableCell className="max-w-0 pl-8 whitespace-normal"><p className="line-clamp-2 leading-snug text-muted-foreground" title={v.note}>{v.liveOnly ? "For real time only. " : ""}{v.note ?? ""}</p></TableCell>
                                <TableCell className="text-muted-foreground tabular-nums">{day(v.createdAt)}</TableCell>
                                <TableCell className="pr-5"><span className="flex items-center justify-end gap-2">{v.active ? <span className="px-2 text-sm text-muted-foreground">In use</span> : !v.liveOnly && <Button size="sm" variant="secondary" onClick={() => void useVersion(id, v.version)}>Use</Button>}<Button size="sm" variant="ghost" aria-expanded={v.version === chosen} onClick={() => go({ page: "game", id, tab: "versions", item: v.version === chosen ? undefined : String(v.version) })}>{v.version === chosen ? "Close" : "Look"}</Button></span></TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </Card>
            {chosen !== undefined && <ProfileView id={id} version={chosen} />}
            {d.laya.length > 0 && <Card><CardHeader><CardTitle className="font-medium">What Laya has learnt</CardTitle></CardHeader><CardContent><ul className="flex flex-col divide-y text-sm">{d.laya.map((c) => <li key={c.name} className="flex flex-wrap justify-between gap-x-6 gap-y-1 py-3 first:pt-0 last:pb-0"><span className="font-medium">{c.name}</span><span className="text-muted-foreground tabular-nums">{[c.training?.rows !== undefined && `${num(c.training.rows)} examples`, c.training?.minutes !== undefined && `${num(c.training.minutes)} minutes`, c.training?.val_after?.balanced !== undefined && `${Math.round(100 * c.training.val_after.balanced)}% right`].filter(Boolean).join(", ")}</span></li>)}</ul></CardContent></Card>}
        </div>
    );
}
