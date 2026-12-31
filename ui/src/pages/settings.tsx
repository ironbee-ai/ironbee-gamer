import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { api, words, type TrainerModel, type TrainerSettings } from "@/lib/api";
import { ENGINES } from "@/lib/play";
import { loadStatus, setLowFaults, useStore } from "@/lib/store";
import { Choice } from "@/parts/choice";
import { PageTitle } from "@/parts/shell";
import { Loading } from "@/parts/working";

function Trainer() {
    const [s, setS] = useState<TrainerSettings | null>(null);
    const [picked, setPicked] = useState<{ provider: string; model: string; effort: string } | null>(null);
    const [problem, setProblem] = useState("");
    const [asking, setAsking] = useState(false);
    useEffect(() => {
        let gone: boolean = false;
        api<TrainerSettings>("GET", "/api/trainer").then(async (now) => {
            if (gone) { return; }
            setS(now);
            setPicked({ provider: now.provider, model: now.model, effort: now.effort ?? "" });
            // Which models Claude Code's short names stand for: its CLI is asked when that is not known.
            if (now.aliasesDue) {
                setAsking(true);
                const named = await api<TrainerSettings>("POST", "/api/trainer/models").catch(() => null);
                if (!gone) {
                    setAsking(false);
                    if (named) { setS(named); void loadStatus().catch(() => undefined); }
                }
            }
        }).catch((e) => !gone && setProblem(words(e)));
        return () => { gone = true; };
    }, []);
    if (!s || !picked) {
        return problem ? <p className="text-muted-foreground" role="status">{problem}</p> : <Loading className="justify-start">Reading what is installed</Loading>;
    }
    const p = s.providers.find((x) => x.provider === picked.provider);
    const model: TrainerModel | undefined = p?.models.find((m) => m.id === picked.model);
    const same: boolean = picked.provider === s.provider && picked.model === s.model && picked.effort === (s.effort ?? "");
    const usual = (models: TrainerModel[] | undefined): string => (models?.find((m) => m.default) ?? models?.[0])?.id ?? "";
    const save = async (): Promise<void> => {
        setProblem("");
        try {
            setS(await api<TrainerSettings>("POST", "/api/trainer", { ...picked, effort: picked.effort || null }));
            await loadStatus();
            toast.success("The trainer is saved");
        } catch (e) {
            setProblem(words(e));
        }
    };
    return (
        <FieldGroup className="gap-4">
            <Choice id="cli" label="Program" value={picked.provider} disabled={s.fromEnv} items={s.providers.map((x) => ({ value: x.provider, label: x.ok ? x.label : `${x.label}, not installed` }))} note={p ? `${p.ok ? "Installed" : "Not installed"}: ${p.detail}. ${p.reads}` : undefined}
                onChange={(provider) => { const next = s.providers.find((x) => x.provider === provider); setPicked({ provider, model: provider === s.provider ? s.model : usual(next?.models), effort: provider === s.provider ? s.effort ?? "" : "" }); }} />
            <Choice id="model" label="Model" value={picked.model} disabled={s.fromEnv || !p?.ok} items={(p?.models ?? []).map((m) => ({ value: m.id, label: `${m.answeredByName ?? m.name}${m.default ? " (default)" : ""}` }))} busy={asking} note={asking ? "Asking the program which models it has" : undefined} onChange={(m) => setPicked({ ...picked, model: m, effort: "" })} />
            <Choice id="effort" label="Effort" value={picked.effort || "own"} disabled={s.fromEnv || !p?.ok} items={[{ value: "own", label: model?.defaultEffort ? `The model's own (${model.defaultEffort})` : "The program's own" }, ...(model?.efforts ?? []).map((e) => ({ value: e, label: e.charAt(0).toUpperCase() + e.slice(1) }))]} onChange={(e) => setPicked({ ...picked, effort: e === "own" ? "" : e })} />
            {s.fromEnv && <FieldDescription>Set by the environment (IBGAMER_TRAINER_PROVIDER, IBGAMER_TRAINER_MODEL, IBGAMER_TRAINER_EFFORT). Start the app without them to choose here.</FieldDescription>}
            {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
            <Button className="self-start" disabled={same || s.fromEnv || !p?.ok || !picked.model} onClick={() => void save()}>Save the trainer</Button>
        </FieldGroup>
    );
}

export function SettingsPage() {
    const status = useStore((s) => s.status);
    const low = useStore((s) => s.settings.lowFaults);
    return (
        <>
            <PageTitle title="Settings" note="Who plays the games, who trains them, and what a test looks for" />
            <div className="grid items-start gap-5 lg:grid-cols-2">
                <Card>
                    <CardHeader><CardTitle className="font-medium">Trainer</CardTitle><CardDescription>Writes the rules, trains and tests the games</CardDescription></CardHeader>
                    <CardContent><Trainer /></CardContent>
                </Card>
                <div className="flex flex-col gap-5">
                    <Card>
                        <CardHeader><CardTitle className="font-medium">Tests</CardTitle><CardDescription>What the tester brings back from a game</CardDescription></CardHeader>
                        <CardContent><Field orientation="horizontal"><FieldContent><FieldLabel htmlFor="low">Show low faults</FieldLabel><FieldDescription>Small things that do not spoil the game. While this is off the tester leaves them out, so they appear nowhere. Turn it on before a test to have them reported too.</FieldDescription></FieldContent><Switch id="low" checked={low} onCheckedChange={(on) => void setLowFaults(on)} /></Field></CardContent>
                    </Card>
                    <Card>
                        <CardHeader><CardTitle className="font-medium">Players</CardTitle><CardDescription>You choose one each time you press Play</CardDescription></CardHeader>
                        <CardContent className="flex flex-col divide-y">
                            {ENGINES.map((e) => {
                                const h = e.id === "laya" ? status?.engines.laya.python : status?.engines[e.id];
                                return (
                                    <div key={e.id} className="flex items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
                                        <div className="flex min-w-0 flex-col gap-0.5"><p className="font-medium">{e.name}</p><p className="text-muted-foreground">{e.what}</p>{h?.ok === false && <p className="text-[0.8rem] break-words text-destructive">Not ready: {h.detail}</p>}</div>
                                        <span className="shrink-0 text-[0.8rem] text-muted-foreground tabular-nums">{e.speed}</span>
                                    </div>
                                );
                            })}
                        </CardContent>
                    </Card>
                </div>
            </div>
        </>
    );
}
