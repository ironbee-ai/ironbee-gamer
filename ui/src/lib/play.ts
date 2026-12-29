/** How a game can be played: its engines and clocks, and why one cannot — as the server takes a play (src/game/configs.ts). */

import type { Checkpoint, Detail, Engine, Health, Pace, PlayConfig, Status, Version } from "@/lib/api";

export interface EngineInfo { id: Engine; name: string; speed: string; what: string }
export const ENGINES: EngineInfo[] = [
    { id: "rules", name: "Rules", speed: "under 1 ms", what: "The rules the trainer wrote, run as code." },
    { id: "laya", name: "Laya", speed: "20 to 30 ms", what: "A model on this computer, taught by the rules." },
    { id: "jev", name: "Jev", speed: "about 275 ms", what: "A hosted model, used with your key." },
];
export const engineName = (engine: string): string => (engine.startsWith("laya") ? "Laya" : /jev/i.test(engine) ? "Jev" : /tester/.test(engine) ? "Tester" : /rules/i.test(engine) ? "Rules" : engine);

export const isLive = (pace?: Pace): boolean => pace === "realtime";
/** The game's config for an engine and clock (live: the clock never waits), when it is played that way. */
export const offered = (d: Detail, engine: Engine, live: boolean): PlayConfig | undefined => d.configs.find((c: PlayConfig): boolean => c.engine === engine && Boolean(c.live) === live);
/** The versions Laya has learnt, newest first (its models are named v<N>-…). */
export const learnt = (d: Detail): number[] => d.laya.map((c: Checkpoint): number => Number(/^v(\d+)-/.exec(c.name)?.[1])).filter((v: number): boolean => v > 0);
const versionOf = (d: Detail, v?: number): Version | undefined => d.profiles.find((p: Version): boolean => p.version === v);
export const pinned = (d: Detail, engine: Engine, live: boolean): number | undefined => versionOf(d, offered(d, engine, live)?.version)?.version;

/** The version that plays: the one a config names, the one Laya learnt, else the one picked or in use. `fixed`: it cannot be picked. */
export function versionFor(d: Detail, engine: Engine, live: boolean, picked?: number): { version?: number; fixed: boolean } {
    const pin: number | undefined = pinned(d, engine, live);
    if (pin !== undefined) {
        return { version: pin, fixed: true };
    }
    const active: number | undefined = d.active?.version;
    if (engine === "laya") {
        const known: number[] = learnt(d);
        return { version: active !== undefined && known.includes(active) ? active : known[0], fixed: true };
    }
    return { version: versionOf(d, picked)?.version ?? active, fixed: false };
}

const health = (s: Status | null, engine: Engine): Health | undefined => (engine === "laya" ? s?.engines.laya.python : s?.engines[engine]);

/** Why an engine cannot play the game with a clock, in a few words; empty: it can. `picked`: the version chosen on its page. */
export function whyNot(d: Detail, s: Status | null, engine: Engine, live: boolean, picked?: number): string {
    if (!d.active) {
        return "not trained yet";
    }
    if (!offered(d, engine, live)) {
        return live && engine !== "jev" && !d.game.configs && d.live.why ? d.live.why : live ? "not in real time" : "not for this game";
    }
    if (health(s, engine)?.ok === false) {
        return "not ready";
    }
    if (engine === "laya") {
        const known: number[] = learnt(d);
        const pin: number | undefined = pinned(d, engine, live);
        return known.length === 0 || (pin !== undefined && !known.includes(pin)) ? "not taught yet" : "";
    }
    if (engine === "rules" && !versionOf(d, versionFor(d, engine, live, picked).version)?.hasTeacher) {
        return "no rules as code";
    }
    return "";
}
/** Why it can play with no clock at all; empty: with one it can. */
export const whyNever = (d: Detail, s: Status | null, engine: Engine, picked?: number): string => (whyNot(d, s, engine, true, picked) ? whyNot(d, s, engine, false, picked) : "");

export const usualEngine = (d?: Detail): Engine | undefined => d?.game.preferredConfig?.engine ?? d?.game.preferredEngine;
/** The engine wanted when it can play, else the first that can; and a clock it can play with. */
export function fallbackEngine(d: Detail, s: Status | null, wanted: Engine, pace?: Pace, picked?: number): { engine: Engine; pace: Pace } {
    const order: Engine[] = [wanted, "laya", "rules", "jev"];
    const engine: Engine = order.find((e: Engine): boolean => !whyNever(d, s, e, picked)) ?? wanted;
    const usual: Pace = pace ?? (d.game.preferredConfig?.live && d.game.preferredConfig.engine === engine ? "realtime" : "watch");
    const can: boolean = !whyNot(d, s, engine, isLive(usual), picked);
    return { engine, pace: can ? usual : isLive(usual) ? "watch" : "realtime" };
}

/** Why a training for this engine and clock cannot start; empty: it can. */
export function trainRefusal(s: Status | null, engine: Engine, live: boolean): string {
    if (engine === "jev" && live) {
        return "Jev is too slow for real time. Pick Rules or Laya to train for it.";
    }
    const python: Health | undefined = s?.engines.laya.python;
    if (engine === "laya" && python?.ok === false) {
        return `Laya is not ready on this computer: ${python.detail}`;
    }
    if (s && !s.trainer.ok) {
        return `The trainer is not ready: ${s.trainer.detail}`;
    }
    return engine === "jev" && s?.engines.jev.ok === false ? `Jev is not ready: ${s.engines.jev.detail}` : "";
}
/** Why Laya cannot be taught the game now; empty: it can. */
export function distillRefusal(d: Detail, s: Status | null): string {
    const python: Health | undefined = s?.engines.laya.python;
    if (python?.ok === false) {
        return `Laya is not ready on this computer: ${python.detail}`;
    }
    return d.active && !d.active.teacher && s && !s.trainer.ok ? `The trainer is not ready: ${s.trainer.detail}` : "";
}
export const testRefusal = (s: Status | null): string => (s && !s.trainer.ok ? `The trainer is not ready: ${s.trainer.detail}` : "");
