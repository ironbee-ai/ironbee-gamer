import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { RunKind } from "@/lib/api";
import { useStore } from "@/lib/store";
import { RunsTable } from "@/parts/runs-table";
import { PageTitle } from "@/parts/shell";

const KINDS: Array<{ id: string; name: string; of: RunKind[] }> = [
    { id: "all", name: "All", of: ["play", "train", "distill", "test"] },
    { id: "play", name: "Plays", of: ["play"] },
    { id: "train", name: "Training", of: ["train", "distill"] },
    { id: "test", name: "Tests", of: ["test"] },
];

export function Activity() {
    const runs = useStore((s) => s.runs);
    const [kind, setKind] = useState("all");
    const [most, setMost] = useState(40);
    const list = runs.filter((r) => KINDS.find((k) => k.id === kind)!.of.includes(r.kind));
    return (
        <>
            <PageTitle title="Activity" note="Every play, training and test that was kept">
                <Tabs value={kind} onValueChange={(v) => setKind(String(v))}><TabsList aria-label="Show">{KINDS.map((k) => <TabsTrigger key={k.id} value={k.id}>{k.name}</TabsTrigger>)}</TabsList></Tabs>
            </PageTitle>
            <RunsTable list={list.slice(0, most)} withGame />
            {list.length > most && <Button variant="secondary" className="self-center" onClick={() => setMost(most + 40)}>Show older runs</Button>}
        </>
    );
}
