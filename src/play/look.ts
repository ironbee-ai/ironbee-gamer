/**
 * A turn of the view: what an action's `look` comes to on a state. A game that locks the mouse (a first- or third-person
 * one) turns by how far the mouse moves, not by where it is; how far is the action's own number, or a field of the state
 * whose distance the extractor measured (how far the mouse has to go to face a thing), which one action can then follow.
 */

import { LookMove } from "../devtools/protocol";
import { GameAction } from "../game/types";

/** The furthest one decision moves the mouse, in pixels. */
export const MAX_LOOK_PX: number = 2_000;

function amount(value: number | string | undefined, state: unknown): number {
    const named: unknown = typeof value === "string" && state !== null && typeof state === "object" ? (state as Record<string, unknown>)[value] : value;
    return typeof named === "number" && Number.isFinite(named) ? Math.max(-MAX_LOOK_PX, Math.min(MAX_LOOK_PX, Math.round(named))) : 0;
}

/** How far the action moves the mouse on this state; nothing when it moves it nowhere (a field that is missing or no number). */
export function lookOf(action: GameAction | undefined, state: unknown): LookMove | undefined {
    if (!action?.look) {
        return undefined;
    }
    const x: number = amount(action.look.x, state);
    const y: number = amount(action.look.y, state);
    return x || y ? { x, y } : undefined;
}
