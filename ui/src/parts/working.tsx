import { useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import type { Run } from "@/lib/api";
import { capital, clock } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The time since `since`, going on by itself: it is what says that a long step is alive. */
export function Since({ since, className }: { since: number; className?: string }) {
    const [now, setNow] = useState(Date.now());
    useEffect(() => {
        setNow(Date.now());
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [since]);
    // Not read out: a screen reader would say every second.
    return <span aria-hidden="true" className={cn("tabular-nums", className)}>{clock(Math.max(0, now - since) / 1000)}</span>;
}

/** Something is being read or done, with nothing to show of it yet. */
export const Loading = ({ children, className }: { children: string; className?: string }) => <p role="status" className={cn("flex items-center justify-center gap-2.5 text-sm text-muted-foreground", className)}><Spinner />{children}</p>;

/** The stages a training or a lesson goes through; a test says each of its steps by itself. */
const stagesOf = (run: Run): Run["progress"] => (run.kind === "test" ? undefined : run.progress);
/** What a run does now, in words; how long such a step takes is left to the list of its steps. */
export function stepOf(run: Run): string {
    const now = stagesOf(run)?.stages.find((s) => s.state === "current");
    const words: string = (now?.detail ?? run.phase).split(", usually")[0];
    // A count says nothing without what is counted.
    return capital(now && /^\d/.test(words) ? `${now.label}, ${words}` : words);
}
/** When that step began. */
export const stepSince = (run: Run): number => stagesOf(run)?.stepAt ?? run.phaseAt ?? run.startedAt;
