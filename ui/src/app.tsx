import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useStore } from "@/lib/store";
import { AddGame } from "@/parts/add-game";
import { RunDialogs } from "@/parts/run-dialogs";
import { Search } from "@/parts/search";
import { Shell } from "@/parts/shell";
import { Activity } from "@/pages/activity";
import { GamePage } from "@/pages/game";
import { Home } from "@/pages/home";
import { Library } from "@/pages/library";
import { SettingsPage } from "@/pages/settings";

function Page() {
    const route = useStore((s) => s.route);
    const loaded = useStore((s) => s.loaded);
    if (!loaded) {
        return <p className="py-24 text-center text-sm text-muted-foreground" role="status">Loading your games</p>;
    }
    switch (route.page) {
        case "library":
            return <Library />;
        case "activity":
            return <Activity />;
        case "settings":
            return <SettingsPage />;
        case "game":
            return <GamePage key={route.id} id={route.id!} tab={route.tab ?? "overview"} item={route.item} />;
        default:
            return <Home />;
    }
}

export const App = () => (
    <TooltipProvider>
        <Shell><Page /></Shell>
        <Search />
        <RunDialogs />
        <AddGame />
        <Toaster position="bottom-right" />
    </TooltipProvider>
);
