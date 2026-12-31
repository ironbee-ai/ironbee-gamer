import { useEffect, useState } from "react";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { api, words, type Shared, type SharedGame } from "@/lib/api";
import { num } from "@/lib/format";
import { engineName } from "@/lib/play";
import { Spinner } from "@/components/ui/spinner";
import { Loading } from "@/parts/working";

const HAVE: Record<string, string> = { missing: "Not in your library", "built-in": "In your library, not trained here", installed: "Downloaded, up to date", update: "Downloaded, a newer one is shared", local: "Trained in your library" };
const ACT: Record<string, string> = { missing: "Download", "built-in": "Get it trained", update: "Update", local: "Replace" };
const pulling = (g: SharedGame): boolean => g.pull?.phase === "downloading" || g.pull?.phase === "installing";
const plays = (g: SharedGame): string => g.plays.filter((p) => p.engine !== "rules").map((p) => `${engineName(p.engine)}${p.live ? " in real time" : ""}${p.mean !== undefined ? ` ${num(p.mean)} ${g.scoreLabel}` : ""}`).join(", ");

/** Games trained and shared, ready to play once downloaded. */
export function HuggingFace() {
    const [d, setD] = useState<Shared | null>(null);
    const [problem, setProblem] = useState("");
    const [sure, setSure] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const load = async (refresh: boolean = false): Promise<void> => {
        setBusy(refresh);
        try {
            const got = await api<Shared>("GET", `/api/hf${refresh ? "?refresh=1" : ""}`);
            setD(got);
            setProblem(got.error ?? "");
        } catch (e) {
            setProblem(words(e));
        }
        setBusy(false);
    };
    useEffect(() => { void load(); }, []);
    const going: boolean = d?.games.some(pulling) ?? false;
    useEffect(() => {
        if (!going) { return; }
        const timer = setInterval(() => void load(), 1500);
        return () => clearInterval(timer);
    }, [going]);
    const pull = async (g: SharedGame, replace: boolean): Promise<void> => {
        setSure(null);
        try {
            await api("POST", "/api/hf/pull", { gameId: g.id, replace });
        } catch (e) {
            setProblem(words(e));
            return;
        }
        await load();
    };
    return (
        <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground"><span className="truncate">{d ? d.repo : problem ? "" : <Loading className="justify-start">Reading what is shared</Loading>}</span><Button size="sm" variant="secondary" busy={busy} onClick={() => void load(true)}><RefreshCwIcon data-icon="inline-start" />Look again</Button></div>
            {problem && <p role="alert" className="text-sm break-words text-destructive">{problem}</p>}
            {d && !d.games.length && !problem && <p className="py-6 text-center text-sm text-muted-foreground">Nothing is shared yet.</p>}
            <ul className="-mr-2 flex max-h-[26rem] flex-col divide-y overflow-y-auto pr-2 [scrollbar-width:thin]">
                {d?.games.map((g) => (
                    <li key={g.id} className="flex items-center gap-4 py-3">
                        <img src={`/api/hf/${g.id}/thumbnail`} alt="" loading="lazy" className="pic h-12 w-[4.8rem] shrink-0 bg-muted" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} />
                        <span className="flex min-w-0 flex-1 flex-col text-sm"><span className="truncate font-medium">{g.name}</span><span className="text-[0.8rem] text-muted-foreground">{sure === g.id ? "This replaces its versions and Laya models here." : [plays(g), HAVE[g.state], `${Math.round(g.size / 1e6)} MB`].filter(Boolean).join(". ")}</span>{g.pull?.phase === "failed" && <span className="text-[0.8rem] text-destructive">{g.pull.error}</span>}{pulling(g) && <Progress className="mt-2" value={g.pull!.totalBytes ? (100 * g.pull!.doneBytes) / g.pull!.totalBytes : 0} aria-label={`Downloading ${g.name}`} />}</span>
                        {pulling(g) ? <span className="flex items-center gap-2 text-[0.8rem] text-muted-foreground"><Spinner />{g.pull!.phase === "installing" ? "Installing" : "Downloading"}</span> : sure === g.id ? <span className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setSure(null)}>Cancel</Button><Button size="sm" onClick={() => void pull(g, true)}>Replace</Button></span> : ACT[g.state] && <Button size="sm" variant="secondary" onClick={() => (g.state === "local" ? setSure(g.id) : void pull(g, false))}><DownloadIcon data-icon="inline-start" />{ACT[g.state]}</Button>}
                    </li>
                ))}
            </ul>
        </div>
    );
}
