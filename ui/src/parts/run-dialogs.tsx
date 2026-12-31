import { useState } from "react";
import { BugIcon, GraduationCapIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Detail, Engine } from "@/lib/api";
import { ENGINES, isLive, testRefusal, trainRefusal } from "@/lib/play";
import { get, isRunning, keepNote, noteOf, set, setupOf, test, train, useStore, wantedEngine } from "@/lib/store";
import { Choice } from "@/parts/choice";

const close = (): void => set({ dialog: null });
const whole = (text: string, min: number, max: number): boolean => text === "" || (/^\d+$/.test(text) && Number(text) >= min && Number(text) <= max);

function Train({ d }: { d: Detail }) {
    const id: string = d.game.id;
    const status = useStore((s) => s.status);
    const running = useStore(isRunning);
    const [engine, setEngine] = useState<Engine>(() => wantedEngine(get(), id));
    const [live, setLive] = useState(() => isLive(setupOf(get(), id).pace));
    const [rounds, setRounds] = useState("3");
    const [note, setNote] = useState(() => noteOf(id));
    const [busy, setBusy] = useState(false);
    const problem: string = running ? "Something is running now. Stop it first." : trainRefusal(status, engine, live && engine !== "jev") || (rounds !== "" && whole(rounds, 1, 20) ? "" : "Rounds must be a whole number from 1 to 20.");
    return (
        <>
            <DialogHeader><DialogTitle>Train {d.game.name}</DialogTitle><DialogDescription>The trainer watches it play, rewrites its rules, and keeps a version only when it scores higher.</DialogDescription></DialogHeader>
            <FieldGroup className="gap-4">
                <div className="grid grid-cols-[1fr_7rem] gap-4">
                    <Choice id="for" label="Who will play it" value={engine} items={ENGINES.map((e) => ({ value: e.id, label: e.name }))} onChange={setEngine} />
                    <Field><FieldLabel htmlFor="rounds">Rounds</FieldLabel><Input id="rounds" type="number" min={1} max={20} value={rounds} onChange={(e) => setRounds(e.target.value)} /></Field>
                </div>
                <Field><FieldLabel htmlFor="note">What should it do better?</FieldLabel><Textarea id="note" rows={3} maxLength={2000} placeholder="You can leave this empty" value={note} onChange={(e) => { setNote(e.target.value); keepNote(id, e.target.value); }} /></Field>
                <Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="live">For real time</FieldLabel><FieldDescription>For a game that never waits for a decision. Not with Jev.</FieldDescription></FieldContent><Switch id="live" checked={live && engine !== "jev"} disabled={engine === "jev"} onCheckedChange={setLive} /></Field>
            </FieldGroup>
            {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
            <DialogFooter><Button variant="ghost" onClick={close}>Cancel</Button><Button disabled={Boolean(problem)} busy={busy} onClick={() => { setBusy(true); void train({ gameId: id, engine, iterations: Number(rounds), live: live && engine !== "jev", note: note.trim() || undefined, version: setupOf(get(), id).version }).finally(() => setBusy(false)); }}><GraduationCapIcon data-icon="inline-start" />Start training</Button></DialogFooter>
        </>
    );
}

function Test({ d }: { d: Detail }) {
    const status = useStore((s) => s.status);
    const running = useStore(isRunning);
    const low = useStore((s) => s.settings.lowFaults);
    const [cases, setCases] = useState("");
    const [seconds, setSeconds] = useState(String(Math.min(180, setupOf(get(), d.game.id).seconds ?? d.game.budgets.gameSeconds)));
    const [seed, setSeed] = useState("");
    const [busy, setBusy] = useState(false);
    const problem: string = running ? "Something is running now. Stop it first." : testRefusal(status) || (!whole(cases, 1, 40) ? "Cases must be a whole number from 1 to 40, or empty." : !whole(seconds, 5, 180) ? "Seconds must be a whole number from 5 to 180." : !whole(seed, 0, 4294967295) ? "The seed must be a whole number, or empty." : "");
    return (
        <>
            <DialogHeader><DialogTitle>Test {d.game.name}</DialogTitle><DialogDescription>It works out the edge cases by itself, tries each one in the game, looks at the pictures for faults and films each fault it finds.</DialogDescription></DialogHeader>
            <FieldGroup className="gap-4">
                <div className="grid grid-cols-3 gap-4">
                    <Field><FieldLabel htmlFor="cases">Most cases</FieldLabel><Input id="cases" type="number" min={1} max={40} placeholder="All" value={cases} onChange={(e) => setCases(e.target.value)} /></Field>
                    <Field><FieldLabel htmlFor="most">Seconds each</FieldLabel><Input id="most" type="number" min={5} max={180} value={seconds} onChange={(e) => setSeconds(e.target.value)} /></Field>
                    <Field><FieldLabel htmlFor="tseed">Seed</FieldLabel><Input id="tseed" inputMode="numeric" placeholder="Random" value={seed} onChange={(e) => setSeed(e.target.value.trim())} /></Field>
                </div>
                <FieldDescription>Leave the cases empty and the tester decides, up to 40. {low ? "Low faults are reported too, as set in Settings." : "Serious and medium faults are reported. Low ones can be turned on in Settings."}</FieldDescription>
            </FieldGroup>
            {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
            <DialogFooter><Button variant="ghost" onClick={close}>Cancel</Button><Button disabled={Boolean(problem)} busy={busy} onClick={() => { setBusy(true); void test({ gameId: d.game.id, ...(cases ? { cases: Number(cases) } : {}), ...(seconds ? { gameSeconds: Number(seconds) } : {}), ...(seed ? { seed: Number(seed) } : {}) }).finally(() => setBusy(false)); }}><BugIcon data-icon="inline-start" />Start test</Button></DialogFooter>
        </>
    );
}

export function RunDialogs() {
    const dialog = useStore((s) => s.dialog);
    const d = useStore((s) => (s.dialog ? s.details[s.dialog.game] : undefined));
    return (
        <>
            <Dialog open={dialog?.name === "train" && Boolean(d)} onOpenChange={(o) => !o && close()}><DialogContent>{d && <Train key={d.game.id} d={d} />}</DialogContent></Dialog>
            <Dialog open={dialog?.name === "test" && Boolean(d)} onOpenChange={(o) => !o && close()}><DialogContent>{d && <Test key={d.game.id} d={d} />}</DialogContent></Dialog>
        </>
    );
}
