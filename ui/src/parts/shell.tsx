import { type ReactNode } from "react";
import { HistoryIcon, HouseIcon, LibraryIcon, PlusIcon, SearchIcon, Settings2Icon, SquareIcon } from "lucide-react";
import { Bee, Letters } from "@/parts/brand";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { coverOf, type Game, type Run } from "@/lib/api";
import { go, href, type Route } from "@/lib/route";
import { doing, set, stop, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { Since } from "@/parts/working";
import { Cover } from "@/parts/cover";

const NAV: { page: Route["page"]; name: string; icon: typeof HouseIcon }[] = [
    { page: "home", name: "Home", icon: HouseIcon },
    { page: "library", name: "Library", icon: LibraryIcon },
    { page: "activity", name: "Activity", icon: HistoryIcon },
    { page: "settings", name: "Settings", icon: Settings2Icon },
];

/** How far a run is, 0 to 100, when it can be told. */
export function donePart(run: Run, gameMs: number): number | null {
    if (run.progress) {
        return run.progress.overall * 100;
    }
    return run.kind === "play" && run.settings.gameSeconds ? Math.min(100, (gameMs / 10 / run.settings.gameSeconds)) : null;
}

function NowRunning() {
    const run = useStore((s) => s.run);
    const here = useStore((s) => s.route.page === "game" && s.route.id === s.run?.gameId);
    // By whole percents: the bar moves, the sidebar is not drawn with every reading.
    const part = useStore((s) => (s.run ? Math.round(donePart(s.run, s.tick?.gameMs ?? 0) ?? -1) : -1));
    const stopping = useStore((s) => s.stopping === s.run?.id);
    if (run?.status !== "running" || here) {
        return null;
    }
    return (
        <div className="flex flex-col gap-3 rounded-md bg-black/45 p-3 ring-1 ring-border">
            <a href={href({ page: "game", id: run.gameId })} className="flex items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Cover src={coverOf(run.gameId)} alt="" className="pic size-10" />
                <span className="flex min-w-0 flex-1 flex-col"><span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Spinner className="size-3" />{doing[run.kind]}<Since since={run.startedAt} className="ml-auto" /></span><span className="truncate text-sm font-medium">{run.gameName}</span></span>
            </a>
            {part >= 0 && <Progress value={part} className={cn(run.kind !== "play" && "running")} aria-label={`${doing[run.kind]} ${run.gameName}`} />}
            <Button variant="destructive" size="sm" busy={stopping} onClick={stop}><SquareIcon data-icon="inline-start" className="fill-current" />{stopping ? "Stopping" : "Stop"}</Button>
        </div>
    );
}

function AppSidebar() {
    const route = useStore((s) => s.route);
    const runs = useStore((s) => s.runs);
    const games = useStore((s) => s.games);
    const recent: Game[] = [...new Set(runs.map((r) => r.gameId))].map((id) => games.find((g) => g.id === id)).filter((g): g is Game => Boolean(g)).slice(0, 5);
    return (
        <Sidebar>
            <SidebarHeader className="px-6 pt-5 pb-4">
                <a href={href({ page: "home" })} className="flex items-center gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"><Bee /><Letters /></a>
            </SidebarHeader>
            <SidebarContent>
                <SidebarGroup className="px-3">
                    <SidebarGroupContent>
                        <SidebarMenu className="gap-1">
                            {NAV.map(({ page, name, icon: Icon }) => (
                                <SidebarMenuItem key={page}>
                                    <SidebarMenuButton isActive={route.page === page || (page === "library" && route.page === "game")} className="h-10 gap-3 px-3 data-active:bg-white data-active:text-black data-active:hover:bg-white data-active:hover:text-black" render={<a href={href({ page })} />}><Icon /><span>{name}</span></SidebarMenuButton>
                                </SidebarMenuItem>
                            ))}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>
                {recent.length > 0 && <SidebarGroup className="px-3">
                    <SidebarGroupLabel className="px-3">Recent games</SidebarGroupLabel>
                    <SidebarGroupContent>
                        <SidebarMenu className="gap-0.5">
                            {recent.map((g) => (
                                <SidebarMenuItem key={g.id}>
                                    <SidebarMenuButton isActive={route.page === "game" && route.id === g.id} className="h-11 gap-3 px-3" render={<a href={href({ page: "game", id: g.id })} />}><Cover src={coverOf(g.id)} alt="" className="pic size-7" /><span>{g.name}</span></SidebarMenuButton>
                                </SidebarMenuItem>
                            ))}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>}
            </SidebarContent>
            <SidebarFooter className="p-4"><NowRunning /></SidebarFooter>
        </Sidebar>
    );
}

const Offline = () => (useStore((s) => s.offline) ? <p role="alert" className="mx-5 rounded-md bg-serious px-4 py-2 text-sm text-white lg:mx-8">IronBee Gamer does not answer. Start it again with ibgamer ui and this page goes on by itself.</p> : null);

export function Shell({ children }: { children: ReactNode }) {
    return (
        <SidebarProvider style={{ "--sidebar-width": "15.5rem" } as React.CSSProperties} className="relative isolate h-svh">
            <img src="/backdrop.jpg" alt="" className="fixed inset-0 -z-20 size-full object-cover" /><div className="backdrop fixed inset-0 -z-10" />
            <AppSidebar />
            <SidebarInset className="min-w-0 overflow-hidden bg-transparent">
                <header className="mx-auto flex h-16 w-full max-w-[1360px] shrink-0 items-center gap-3 px-5 lg:px-8">
                    <SidebarTrigger className="md:hidden" />
                    <Button variant="secondary" className="w-full min-w-0 max-w-80 shrink justify-start bg-card font-normal text-foreground/75" onClick={() => set({ search: true })}><SearchIcon data-icon="inline-start" className="text-primary" />Search games<kbd className="ml-auto font-sans text-xs">⌘K</kbd></Button>
                    <Button variant="secondary" className="ml-auto bg-card" onClick={() => set({ dialog: { name: "add", game: "" } })}><PlusIcon data-icon="inline-start" className="text-primary" /><span className="max-sm:sr-only">Add game</span></Button>
                </header>
                <Offline />
                <div data-scroll className="min-h-0 flex-1 overflow-y-auto [scrollbar-color:rgb(255_255_255/0.2)_transparent] [scrollbar-width:thin]">
                    <div className="mx-auto flex w-full max-w-[1360px] flex-col gap-7 px-5 pt-2 pb-12 lg:px-8">{children}</div>
                </div>
            </SidebarInset>
        </SidebarProvider>
    );
}

export function PageTitle({ title, note, children }: { title: string; note?: string; children?: ReactNode }) {
    return (
        <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-col gap-1">
                <h1 className="text-[1.6rem] leading-tight font-medium tracking-tight">{title}</h1>
                {note && <p className="text-sm text-foreground/75">{note}</p>}
            </div>
            {children}
        </div>
    );
}

export function Section({ title, more, children }: { title: string; more?: Route; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
                <h2 className="text-lg font-medium tracking-tight">{title}</h2>
                {more && <Button variant="ghost" size="sm" className="text-primary" onClick={() => go(more)}>See all</Button>}
            </div>
            {children}
        </section>
    );
}
