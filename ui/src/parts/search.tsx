import { useEffect, useMemo, useRef, useState } from "react";
import { SearchIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { coverOf, type Game } from "@/lib/api";
import { go } from "@/lib/route";
import { get, play, set, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Cover } from "@/parts/cover";

const MOST: number = 30;
/** The games a text finds, those whose name begins with it first; "play tetris" finds Tetris to play it at once. */
function find(games: Game[], text: string): { now: boolean; list: Game[] } {
    const now: boolean = /^play\s+/i.test(text);
    const q: string = text.replace(/^play\s+/i, "").trim().toLowerCase();
    const place = (g: Game): number => {
        const name: string = g.name.toLowerCase();
        return name.startsWith(q) ? 0 : name.includes(` ${q}`) ? 1 : name.includes(q) || g.id.includes(q) ? 2 : g.tags.some((t: string): boolean => t.toLowerCase().startsWith(q)) ? 3 : 9;
    };
    const list: Game[] = q ? games.map((g: Game) => ({ g, at: place(g) })).filter((x) => x.at < 9).sort((a, b) => a.at - b.at).map((x) => x.g) : games;
    return { now, list: list.slice(0, MOST) };
}

/** Its own state, and a plain list: typing redraws these rows alone, never the page behind. */
function List() {
    const games = useStore((s) => s.games);
    const [text, setText] = useState("");
    const [at, setAt] = useState(0);
    const rows = useRef<HTMLUListElement>(null);
    const { now, list } = useMemo(() => find(games, text), [games, text]);
    // In braces: Chrome's scrollIntoView answers with a promise, which is no clean-up.
    useEffect(() => { rows.current?.children[at]?.scrollIntoView({ block: "nearest" }); }, [at]);
    const open = (g: Game, playing: boolean): void => {
        set({ search: false });
        if (playing) {
            void play(g.id);
        } else {
            go({ page: "game", id: g.id });
        }
    };
    return (
        <>
            <label className="flex items-center gap-3 border-b px-4">
                <SearchIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <input
                    autoFocus value={text} placeholder="Find a game, or type play tetris" aria-label="Find a game" role="combobox" aria-expanded="true" aria-controls="found" aria-activedescendant={list[at] ? `found-${list[at].id}` : undefined}
                    className="h-13 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
                    onChange={(e) => { setText(e.target.value); setAt(0); }}
                    onKeyDown={(e) => {
                        const by: number = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                        if (by && list.length) {
                            e.preventDefault();
                            setAt((at + by + list.length) % list.length);
                        } else if (e.key === "Enter" && list[at]) {
                            open(list[at], now);
                        }
                    }}
                />
            </label>
            <ul ref={rows} id="found" role="listbox" aria-label="Games" className="max-h-[min(24rem,60vh)] overflow-y-auto overscroll-contain p-2 [scrollbar-width:thin]">
                {list.map((g, i) => (
                    <li key={g.id} id={`found-${g.id}`} role="option" aria-selected={i === at} onMouseMove={() => i !== at && setAt(i)} onClick={() => open(g, now)} className={cn("flex h-12 cursor-pointer items-center gap-3 rounded-md px-2 text-sm", i === at && "bg-accent")}>
                        <Cover src={coverOf(g.id)} alt="" width="48" height="30" decoding="async" loading="lazy" className="pic h-[30px] w-12 bg-muted" />
                        <span className="flex-1 truncate">{now ? `Play ${g.name}` : g.name}</span>
                        {i === at && <kbd className="font-sans text-xs text-muted-foreground">Enter</kbd>}
                    </li>
                ))}
            </ul>
            {!list.length && <p className="px-4 pt-4 pb-6 text-center text-sm text-muted-foreground">No game matches.</p>}
        </>
    );
}

export function Search() {
    const open = useStore((s) => s.search);
    return (
        <Dialog open={open} onOpenChange={(o) => o !== get().search && set({ search: o })}>
            <DialogContent showCloseButton={false} className="top-[18%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg">
                <DialogHeader className="sr-only"><DialogTitle>Search games</DialogTitle><DialogDescription>Type a name and press Enter</DialogDescription></DialogHeader>
                <List />
            </DialogContent>
        </Dialog>
    );
}
