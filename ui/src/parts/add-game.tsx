import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { api, words } from "@/lib/api";
import { clock } from "@/lib/format";
import { definitionOf, EMPTY, idOf, idOfUrl, targetOf, verdictOf, type Apk, type Draft, type Input as InputStep, type Point, type Probe, type Reader } from "@/lib/new-game";
import { ENGINES, trainRefusal } from "@/lib/play";
import { go } from "@/lib/route";
import { keepNote, loadGames, set as setStore, train, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Choice, Radios } from "@/parts/choice";
import { HuggingFace } from "@/parts/hugging-face";
import { Loading } from "@/parts/working";

const STEPS: string[] = ["Page", "Start", "Game", "Player"];
const KEYS: string[] = ["Space", "Enter", "ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"];
const between = (text: string, min: number, max: number, whole: boolean): boolean => text.trim() !== "" && Number(text) >= min && Number(text) <= max && (!whole || Number.isInteger(Number(text)));

function Wizard({ close }: { close: () => void }) {
    const status = useStore((s) => s.status);
    const busy = useStore((s) => s.run?.status === "running");
    const [step, setStep] = useState(0);
    const [d, setD] = useState<Draft>(EMPTY);
    const put = (part: Partial<Draft>): void => setD((x) => ({ ...x, ...part }));
    /** What was chosen or written here: the trainer's reader does not put its own over it. */
    const touched = useRef({ start: false, score: false, goal: false });
    const [probe, setProbe] = useState<Probe | null>(null);
    const [picture, setPicture] = useState("");
    const [apk, setApk] = useState<Apk | null>(null);
    const [looking, setLooking] = useState("");
    const [reader, setReader] = useState<Reader | null>(null);
    const [reading, setReading] = useState<{ since: number; phase: string } | null>(null);
    /** Why the game's code is not read; empty: it is, it is being read, or nothing was opened yet. */
    const [unread, setUnread] = useState("");
    const [found, setFound] = useState<InputStep[] | null>(null);
    const [note, setNote] = useState("");
    const [problem, setProblem] = useState("");
    const [saving, setSaving] = useState(false);
    /** Next, or Add the game, was pressed before the game was read: it is done by itself once it is. */
    const [onward, setOnward] = useState(false);
    const [, redraw] = useState(0);
    /** Counts the looks and the readers: what an earlier one answers is left unread. */
    const look = useRef(0), job = useRef(0);
    useEffect(() => () => { look.current++; job.current++; }, []);
    useEffect(() => {
        if (!reading) { return; }
        const timer = setInterval(() => redraw((n) => n + 1), 1000);
        return () => clearInterval(timer);
    }, [reading]);

    const target = probe && targetOf(probe);
    const view = { w: probe?.viewport?.width ?? 1280, h: probe?.viewport?.height ?? 720 };
    const trainerOff: boolean = status?.trainer.ok === false;

    const forget = (): void => {
        look.current++;
        job.current++;
        // What the reader of the page before filled in goes with it.
        setD((x) => ({ ...x, ...(found ? { start: "none" as const } : {}), click: null, ...(reader?.score && !touched.current.score ? { scoring: "state" as const, expression: "" } : {}), ...(reader?.goal && !touched.current.goal ? { goal: "" } : {}) }));
        setProbe(null); setPicture(""); setApk(null); setReader(null); setReading(null); setFound(null); setNote(""); setProblem(""); setLooking(""); setUnread("");
    };
    const open = async (): Promise<void> => {
        const url: string = d.url.trim();
        if (!/^https?:\/\//.test(url)) {
            setProblem("Enter the game's address, beginning with http:// or https://.");
            return;
        }
        forget();
        const mine: number = look.current;
        setLooking("Opening the page and looking at it, a few seconds");
        try {
            const got = await api<{ probe: Probe; screenshot?: string }>("POST", "/api/probe", { url });
            if (mine !== look.current) { return; }
            setProbe(got.probe);
            setPicture(got.screenshot ? `${got.screenshot}?t=${Date.now()}` : "");
            setD((x) => ({ ...x, name: x.name || (got.probe.title ?? "").slice(0, 60), id: x.id || idOfUrl(url) }));
            // Its own state is the best a game can be read by: the trainer goes to its code without being asked.
            if (trainerOff) { setUnread(`the trainer is not ready: ${status?.trainer.detail ?? "its CLI was not found"}`); } else { void read(url, got.probe); }
        } catch (e) {
            if (mine === look.current) { setProblem(words(e)); }
        }
        if (mine === look.current) { setLooking(""); }
    };
    const upload = async (file: File | undefined): Promise<void> => {
        forget();
        if (!file) { return; }
        put({ url: "" });
        const mine: number = look.current;
        setLooking(`Uploading ${file.name} (${(file.size / 1048576).toFixed(1)} MB) and reading it`);
        try {
            const answer = await fetch("/api/android/apk", { method: "POST", headers: { "content-type": "application/vnd.android.package-archive" }, body: file });
            const data = (await answer.json().catch(() => ({}))) as Apk & { error?: string };
            if (!answer.ok) { throw new Error(data.error ?? `HTTP ${answer.status}`); }
            if (mine !== look.current) { return; }
            setApk(data);
            const name: string = data.label || data.package.split(".").pop()!;
            setD((x) => ({ ...x, name: x.name || name, id: x.id || idOf(name), scoring: "state" }));
        } catch (e) {
            if (mine === look.current) { setProblem(`This APK could not be read: ${words(e)}`); }
        }
        if (mine === look.current) { setLooking(""); }
    };
    const take = (r: Reader): void => {
        const filled: string[] = [], left: string[] = [], part: Partial<Draft> = {};
        if (r.start?.length) {
            if (touched.current.start) {
                left.push("a start");
            } else {
                const first = r.start.find((s) => s.press || s.click);
                setFound(r.start);
                Object.assign(part, first?.press ? { start: "key", key: first.press[0] } : first?.click ? { start: "click", click: typeof first.click === "object" ? first.click : { x: 0.5, y: 0.5 } } : {});
                filled.push("the start");
            }
        }
        if (r.score) {
            if (touched.current.score) { left.push("a score"); } else { Object.assign(part, { scoring: "expression", expression: r.score }); filled.push("the score"); }
        }
        if (r.goal) {
            if (touched.current.goal) { left.push("how it is played"); } else { part.goal = r.goal; filled.push("how it is played"); }
        }
        put(part);
        setReader(r);
        setNote(["The game's own state is read now.", r.url ? `It opens at ${r.url}, so the game is added with that address.` : "", filled.length ? `It filled in ${filled.join(", ")}.` : "", left.length ? `It also found ${left.join(", ")}, but what you chose is kept.` : ""].filter(Boolean).join(" "));
    };
    const read = async (url: string, page: Probe | null): Promise<void> => {
        const mine: number = ++job.current;
        setProblem(""); setNote(""); setUnread("");
        setReading({ since: Date.now(), phase: "" });
        try {
            const { reader: begun } = await api<{ reader: { id: string } }>("POST", "/api/reader", { url, ...(page?.viewport ? { viewport: page.viewport } : {}) });
            for (;;) {
                await new Promise((resolve) => setTimeout(resolve, 3000));
                if (mine !== job.current) { return; }
                const { reader: now } = await api<{ reader: { status: string; phase: string; error?: string; result?: Reader } }>("GET", `/api/reader/${encodeURIComponent(begun.id)}`);
                if (mine !== job.current) { return; }
                if (now.status === "running") {
                    setReading((r) => r && { ...r, phase: now.phase });
                    continue;
                }
                if (!now.result) { throw new Error(now.error ?? "The trainer could not write a reader."); }
                take(now.result);
                break;
            }
        } catch (e) {
            if (mine === job.current) { setUnread(words(e)); }
        }
        if (mine === job.current) { setReading(null); }
    };
    const stopReading = (): void => { job.current++; setReading(null); setUnread("you stopped it"); };
    const chooseStart = (part: Partial<Draft>): void => { touched.current.start = true; setFound(null); setProblem(""); put(part); };
    const pick = (e: MouseEvent<HTMLImageElement>): void => {
        if (step !== 1 || !target) { return; }
        const r: DOMRect = e.currentTarget.getBoundingClientRect(), b = target.box;
        const x: number = (((e.clientX - r.left) / r.width) * view.w - b.x) / b.width, y: number = (((e.clientY - r.top) / r.height) * view.h - b.y) / b.height;
        if (x < 0 || x > 1 || y < 0 || y > 1) {
            setProblem("Pick a point on the game itself, inside the frame.");
            return;
        }
        chooseStart({ start: "click", click: { x: Number(x.toFixed(3)), y: Number(y.toFixed(3)) } });
    };

    /** What a step still waits for, or refuses; empty: it can go on. */
    const missing = (n: number): string => {
        if (n === 0) {
            return apk ? "" : looking ? "It is being read." : !probe ? d.url.trim() ? "Next opens the page and looks at it." : "Enter the address of the game, or choose an APK." : verdictOf(probe).ok || reader ? "" : reading ? "The trainer is reading the game's code." : "The game's code has to be read first.";
        }
        if (n === 1) {
            return apk ? "" : !between(d.loading || "0", 0, 20, false) ? "Loading time must be from 0 to 20 seconds." : d.start === "click" && !target ? "Nothing on this page takes a click. Choose a key, or that it starts by itself." : d.start === "click" && !d.click ? "Click the picture where the game is started." : "";
        }
        if (n === 2) {
            const empty: string[] = [...(d.name.trim() ? [] : ["a name"]), ...(d.id.trim() ? [] : ["an id"])];
            return d.id.trim() && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(d.id.trim()) ? "The id takes lowercase letters, digits and dashes." : !between(d.seconds, 5, 600, true) ? "Seconds must be a whole number from 5 to 600." : d.scoring === "expression" && !d.expression.trim() ? "Write the expression, or let the trainer read the score." : empty.length ? `It still needs ${empty.join(", ")}.` : "";
        }
        return d.trainNow && busy ? "Something is running now. Turn off training now, or wait for its end." : d.trainNow && !between(d.rounds, 1, 20, true) ? "Rounds must be a whole number from 1 to 20." : d.trainNow ? trainRefusal(status, d.engine, d.live && d.engine !== "jev") : "";
    };
    const waits: string = missing(step);
    const move = (by: number): void => { setProblem(""); setStep((n) => (apk && n + by === 1 ? n + 2 * by : n + by)); };
    const save = async (): Promise<void> => {
        const first: number = STEPS.findIndex((_, n) => missing(n) !== "");
        if (first >= 0) { setStep(first); return; }
        setSaving(true);
        const id: string = d.id.trim();
        try {
            await api("POST", "/api/games", definitionOf(d, { probe, reader, apk, found, picture }));
            await loadGames();
        } catch (e) {
            setProblem(words(e));
            setSaving(false);
            return;
        }
        if (d.note.trim()) { keepNote(id, d.note.trim()); }
        close();
        go({ page: "game", id });
        if (d.trainNow) { void train({ gameId: id, engine: d.engine, iterations: Number(d.rounds), live: d.live && d.engine !== "jev", note: d.note.trim() || undefined }); }
    };

    /** Whether what the pressed button waits for is under way: the look at the page, or the reading of the code. */
    const working: boolean = step === 0 ? Boolean(looking) || (waits !== "" && reading !== null) : step === 3 && reading !== null;
    /** Next (and Enter) goes on, or opens the page and waits for what it still needs. */
    const canNext: boolean = !waits || (step === 0 && (working || (!probe && d.url.trim() !== "")));
    const next = (): void => {
        if (!waits) { move(1); return; }
        setOnward(true);
        if (!working) { void open(); }
    };
    const add = (): void => { if (working) { setOnward(true); } else { void save(); } };
    useEffect(() => {
        if (!onward || working) { return; }
        setOnward(false);
        if (waits) { return; }
        // A code that could not be read is said first: the game is then added only when the button is pressed again.
        if (step === 0) { move(1); } else if (step === 3 && reader) { void save(); }
    }, [onward, working, waits, step, reader]);

    const at: Point | null = d.click;
    const verdict = probe && verdictOf(probe);
    /** What reading the code came to, in words; how the game is read without it, said wherever it matters. */
    const less: string = !unread || reader ? "" : `The game's code is not read: ${unread.replace(/\.$/, "")}. ${verdict?.ok ? `The game is read ${probe?.suggested === "pixels" ? "by its pixels" : "as it is drawn"} instead, which is less exact.` : "This game cannot be read without it."}`;
    /** What to do while the code is read, on the step that is shown. */
    const meanwhile: string = step === 3 ? (onward ? "The game is added by itself when this is done. Keep this window open." : "You do not have to wait: press Add the game, and it is added by itself when this is done.") : step > 0 || verdict?.ok ? "You do not have to wait: go on with the steps." : "This game cannot be read without it, so Next waits for it.";
    const codeBox = <div className="flex items-start gap-4 rounded-md border p-4">
        {reading && <Spinner className="mt-0.5" />}
        <div className="flex flex-1 flex-col gap-1 text-sm">
            <p className="font-medium">{reading ? "Reading the game's code, a few minutes" : reader ? "The game's code is read" : "The game's code is not read"}</p>
            <p className="text-muted-foreground">{reading ? `${reading.phase ? reading.phase.charAt(0).toUpperCase() + reading.phase.slice(1) : "Starting"}, ${clock((Date.now() - reading.since) / 1000)}.` : reader ? "It knows where things are, the score and the end of a game." : less}</p>
            {reading && <p>{meanwhile}</p>}
        </div>
        <Button type="button" size="sm" variant="secondary" disabled={!reading && trainerOff} onClick={() => (reading ? stopReading() : void read(d.url.trim(), probe))}>{reading ? "Stop" : reader ? "Read again" : "Try again"}</Button>
    </div>;
    return (
        <form className="flex flex-col gap-5" noValidate onSubmit={(e) => { e.preventDefault(); if (step === 3) { if (!waits) { add(); } } else if (canNext) { next(); } }}>
            <ol className="grid grid-cols-4 gap-2 text-[0.8rem]">{STEPS.map((name, n) => <li key={name} aria-current={n === step ? "step" : undefined} className={cn("border-t-2 pt-2 text-muted-foreground", n <= step && "border-primary text-foreground")}>{n + 1}. {name}</li>)}</ol>
            {step === 0 && <FieldGroup className="gap-4">
                <Field><FieldLabel htmlFor="url">Address of the game</FieldLabel><div className="flex gap-2"><Input id="url" type="url" placeholder="https://" value={d.url} onChange={(e) => { if (probe || apk || looking) { forget(); } put({ url: e.target.value }); }} /><Button type="button" variant="secondary" disabled={!d.url.trim() || Boolean(looking)} busy={Boolean(looking) && !onward} onClick={() => void open()}>Open it</Button></div></Field>
                {!probe && <Field><FieldLabel htmlFor="apk">Or an Android game</FieldLabel><Input id="apk" type="file" accept=".apk,application/vnd.android.package-archive" onChange={(e) => void upload(e.target.files?.[0])} /><FieldDescription>Its APK file. It is played on the emulator.</FieldDescription></Field>}
                {looking && <Loading className="justify-start">{looking}</Loading>}
                {verdict && (verdict.ok || !(reading || reader)) && <p className={cn("text-sm leading-relaxed", verdict.ok ? "text-foreground" : "text-destructive")}>{verdict.text}</p>}
                {verdict && !verdict.ok && (reading || reader) && <p className="text-sm leading-relaxed">{reader ? "It is read by its own code." : "Nothing is drawn on a canvas here. The game's own code is being looked at."}</p>}
                {apk && <p className="text-sm leading-relaxed">An Android game: {apk.label || apk.package}. It is read by {apk.unity ? "its own objects" : "its screen"}, and the trainer finds the way in when it is first trained.{!apk.runsHere && <span className="text-destructive"> It is built for {apk.abis.join(", ")}, not {apk.abi}: the emulator may not run it.</span>}</p>}
                {probe && codeBox}
            </FieldGroup>}
            {step === 1 && <FieldGroup className="gap-4">
                <Radios label="What begins the game" value={d.start} onChange={(start) => chooseStart({ start })} items={[{ value: "none", label: "It starts by itself" }, { value: "key", label: "Press a key" }, { value: "click", label: "Click on the game", note: "pick the place on the picture", off: !target }]} />
                {d.start === "key" && <Choice id="key" label="Key" value={d.key} items={[...new Set([...KEYS, d.key])].map((k) => ({ value: k, label: k }))} onChange={(key) => chooseStart({ key })} />}
                {found && <p className="text-sm text-muted-foreground">The start the trainer found in the code is used, all {found.length === 1 ? "of it" : `${found.length} steps`}. Choosing another replaces it.</p>}
                <Field><FieldLabel htmlFor="load">Loading time, in seconds</FieldLabel><Input id="load" type="number" min={0} max={20} step={0.5} className="w-28" value={d.loading} onChange={(e) => put({ loading: e.target.value })} /></Field>
            </FieldGroup>}
            {step <= 1 && picture && <div className="relative overflow-hidden rounded-md ring-1 ring-border">
                <img src={picture} alt="The game's page" onClick={pick} className={cn("w-full", step === 1 && target && "cursor-crosshair")} />
                {target && <span className="pointer-events-none absolute border-2 border-primary" style={{ left: `${(100 * target.box.x) / view.w}%`, top: `${(100 * target.box.y) / view.h}%`, width: `${(100 * target.box.width) / view.w}%`, height: `${(100 * target.box.height) / view.h}%` }} />}
                {target && at && d.start === "click" && <span className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-black bg-primary" style={{ left: `${(100 * (target.box.x + at.x * target.box.width)) / view.w}%`, top: `${(100 * (target.box.y + at.y * target.box.height)) / view.h}%` }} />}
            </div>}
            {step === 2 && <FieldGroup className="gap-4">
                <div className="grid grid-cols-2 gap-4">
                    <Field><FieldLabel htmlFor="name">Name</FieldLabel><Input id="name" value={d.name} onChange={(e) => put({ name: e.target.value })} /></Field>
                    <Field><FieldLabel htmlFor="id">Id</FieldLabel><Input id="id" placeholder="my-game" value={d.id} onChange={(e) => put({ id: e.target.value })} /></Field>
                </div>
                <Field><FieldLabel htmlFor="goal">How is it played? <span className="font-normal text-muted-foreground">Optional</span></FieldLabel><Textarea id="goal" rows={3} placeholder="The keys, the aim, when it ends, and the mode to play, such as practice or online" value={d.goal} onChange={(e) => { touched.current.goal = e.target.value.trim() !== ""; put({ goal: e.target.value }); }} /><FieldDescription>{d.goal.trim() && !touched.current.goal ? "Written from the game's code. You can change it." : d.goal.trim() ? "Your words are used." : reading ? "Left empty, it is filled in when the game's code is read." : "Left empty, the trainer writes it at the first training."}</FieldDescription></Field>
                <Radios label="Who reads the score" value={d.scoring} onChange={(scoring) => { touched.current.score = true; put({ scoring }); }} items={[{ value: "state", label: "The trainer reads the score" }, { value: "expression", label: "I know where the page keeps it", off: Boolean(apk) }]} />
                {d.scoring === "expression" && <Field><FieldLabel htmlFor="expression">Page expression</FieldLabel><Textarea id="expression" rows={2} spellCheck={false} className="font-mono text-xs" placeholder="({ over: game.over, score: game.score })" value={d.expression} onChange={(e) => { touched.current.score = true; put({ expression: e.target.value }); }} /></Field>}
                <div className="grid grid-cols-2 gap-4">
                    <Field><FieldLabel htmlFor="counts">The score counts</FieldLabel><Input id="counts" value={d.label} onChange={(e) => put({ label: e.target.value })} /></Field>
                    <Field><FieldLabel htmlFor="per">Seconds per game</FieldLabel><Input id="per" type="number" min={5} max={600} value={d.seconds} onChange={(e) => put({ seconds: e.target.value })} /></Field>
                </div>
            </FieldGroup>}
            {step === 3 && <FieldGroup className="gap-4">
                <Radios label="Who plays it" value={d.engine} onChange={(engine) => put({ engine })} items={ENGINES.map((e) => ({ value: e.id, label: e.name, note: e.speed }))} />
                <Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="now">Train it now</FieldLabel><FieldDescription>It plays only after its first training.</FieldDescription></FieldContent><Switch id="now" checked={d.trainNow} onCheckedChange={(trainNow) => put({ trainNow })} /></Field>
                {d.trainNow && <>
                    <Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="real">For real time</FieldLabel><FieldDescription>For a game that never waits for a decision. Not with Jev.</FieldDescription></FieldContent><Switch id="real" disabled={d.engine === "jev"} checked={d.live && d.engine !== "jev"} onCheckedChange={(live) => put({ live })} /></Field>
                    <div className="grid grid-cols-[7rem_1fr] gap-4">
                        <Field><FieldLabel htmlFor="r">Rounds</FieldLabel><Input id="r" type="number" min={1} max={20} value={d.rounds} onChange={(e) => put({ rounds: e.target.value })} /></Field>
                        <Field><FieldLabel htmlFor="tell">Notes for the trainer</FieldLabel><Textarea id="tell" rows={2} maxLength={2000} placeholder="You can leave this empty" value={d.note} onChange={(e) => put({ note: e.target.value })} /></Field>
                    </div>
                </>}
            </FieldGroup>}
            {step > 0 && reading && codeBox}
            {step > 0 && less && <p role="status" className="text-sm leading-relaxed">{less}</p>}
            {note && <p className="text-sm leading-relaxed text-muted-foreground">{note}</p>}
            {problem && <p role="alert" className="text-sm leading-relaxed text-destructive">{problem}</p>}
            <div className="flex items-center gap-3 border-t pt-4">
                <p className="flex-1 text-[0.8rem] text-muted-foreground" role="status">{waits}</p>
                {step > 0 && <Button type="button" variant="ghost" onClick={() => { setOnward(false); move(-1); }}>Back</Button>}
                {step < 3 ? <Button key="next" type="button" disabled={!canNext} busy={onward} onClick={next}>Next</Button> : <Button key="add" type="submit" disabled={Boolean(waits)} busy={saving || onward}>Add the game</Button>}
            </div>
        </form>
    );
}

export function AddGame() {
    const open = useStore((s) => s.dialog?.name === "add");
    const [from, setFrom] = useState("link");
    const close = (): void => setStore({ dialog: null });
    return (
        <Dialog open={open} onOpenChange={(o) => !o && close()}>
            <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-xl">
                <DialogHeader><DialogTitle>Add a game</DialogTitle><DialogDescription>From its address or its APK, or ready to play from Hugging Face.</DialogDescription></DialogHeader>
                <Tabs value={from} onValueChange={(v) => setFrom(String(v))} className="gap-5">
                    <TabsList className="w-full"><TabsTrigger value="link">Your own</TabsTrigger><TabsTrigger value="hf">Hugging Face</TabsTrigger></TabsList>
                    <TabsContent value="link" keepMounted><Wizard close={close} /></TabsContent>
                    <TabsContent value="hf"><HuggingFace /></TabsContent>
                </Tabs>
            </DialogContent>
        </Dialog>
    );
}
