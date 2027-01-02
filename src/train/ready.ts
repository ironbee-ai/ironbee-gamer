/**
 * A game made ready for its training: what the person who added it did not have to know is found out first, by the
 * trainer, and saved with the game, the way into its play (src/reader/start-finder.ts), then how it is played when
 * nobody wrote it (src/reader/goal-writer.ts). Every training passes here: the first one (train-for.ts) and one that
 * checks and fixes (src/improve/).
 */

import { GameBrowser } from "../devtools/client";
import { GameDefinition } from "../game/types";
import { GameSource, Library } from "../library/store";
import { GoalWriter, WriteGoalOptions } from "../reader/goal-writer";
import { FindStartOptions, FoundStart, StartFinder } from "../reader/start-finder";
import { customScriptOf } from "../run/play";

import path from "path";

/** What the trainer finds out by looking at the game; one left out is not asked for. */
export interface GameLooks {
    /**
     * The way into the game's play, found by the trainer (src/reader/start-finder.ts): asked before anything else for a
     * game the person added whose start was not found so (`startFound`). None: the start is taken as it is.
     */
    findStart?(options: FindStartOptions): Promise<FoundStart>;
    /** How the game is played, written by the trainer (src/reader/goal-writer.ts): asked for a game added without it. */
    writeGoal?(options: WriteGoalOptions): Promise<string>;
}

export interface ReadyOptions {
    workDir: string;
    signal?: AbortSignal;
    onLog?(line: string): void;
    onPhase?(detail: string): void;
}

/** The looks as a run takes them: its browser, its trainer. */
export function gameLooks(deps: { openBrowser(): GameBrowser; ask(prompt: string, workDir: string, signal?: AbortSignal): Promise<string> }): GameLooks {
    return {
        findStart: (o: FindStartOptions): Promise<FoundStart> => new StartFinder(deps).find(o),
        writeGoal: (o: WriteGoalOptions): Promise<string> => new GoalWriter(deps).write(o),
    };
}

/** The game with the way in that was found: its start, and whether that leads to a match on a server. */
export function withStart(game: GameDefinition, found: FoundStart): GameDefinition {
    const { online: _before, ...rest } = game;
    return { ...rest, start: found.start, startFound: true, ...(found.online ? { online: true } : {}) };
}

/**
 * A game the person added is played only once its way in is found: a start that stops on a menu has every game of
 * the training played on the menu, and the version learns the menu. Found, the start is saved with the game.
 */
async function wayIn(library: Library, looks: GameLooks, game: GameDefinition, options: ReadyOptions): Promise<GameDefinition> {
    if (!looks.findStart || game.startFound || library.sourceOf(game.id) !== GameSource.USER) {
        return game;
    }
    const log: (line: string) => void = (line: string): void => options.onLog?.(line);
    log(`— finding the way into ${game.name}'s play: the trainer reads each screen and names the next input, then the steps are checked on a fresh load`);
    const customScript: string | undefined = customScriptOf(library, { game });
    const found: FoundStart = await looks.findStart({
        game,
        ...(customScript ? { customScript } : {}),
        workDir: path.join(options.workDir, "start"),
        ...(options.signal ? { signal: options.signal } : {}),
        onLog: log,
        onPhase: (text: string): void => options.onPhase?.(text),
    });
    const saved: GameDefinition = library.saveGame(withStart(game, found));
    if (found.online) {
        log("its play is a match on a server: played with the clock running, one game at a time");
    }
    log(
        found.added
            ? `the way in: ${found.added} step${found.added === 1 ? "" : "s"} added to the start, checked on seed${found.verifiedOn.length === 1 ? "" : "s"} ${found.verifiedOn.join(", ")}` +
                  (library.profiles(game.id).length ? " — the versions there are were set up from the screens the old start stopped on" : "")
            : `the start already reaches play (checked on seed ${found.verifiedOn.join(", ")})`
    );
    return saved;
}

/**
 * How the game is played, when the person who added it left it empty: written from its play (the way in is found by
 * then), saved with the game. Not found: said, and the training goes on from what the screens show; the next asks again.
 */
async function howPlayed(library: Library, looks: GameLooks, game: GameDefinition, options: ReadyOptions): Promise<GameDefinition> {
    if (!looks.writeGoal || game.goal) {
        return game;
    }
    options.onLog?.(`— working out how ${game.name} is played: nobody wrote it, so the trainer tries the controls and reads the screens`);
    const customScript: string | undefined = customScriptOf(library, { game });
    let goal: string;
    try {
        goal = await looks.writeGoal({
            game,
            ...(customScript ? { customScript } : {}),
            workDir: path.join(options.workDir, "goal"),
            ...(options.signal ? { signal: options.signal } : {}),
            onPhase: (text: string): void => options.onPhase?.(text),
        });
    } catch (err: unknown) {
        if (options.signal?.aborted) {
            throw err;
        }
        options.onLog?.(`how it is played is not known yet (${err instanceof Error ? err.message : String(err)}): the training goes on without it`);
        return game;
    }
    const saved: GameDefinition = library.saveGame({ ...game, goal });
    options.onLog?.(`how it is played: ${goal}`);
    return saved;
}

export async function readyGame(library: Library, looks: GameLooks, gameId: string, options: ReadyOptions): Promise<GameDefinition> {
    return howPlayed(library, looks, await wayIn(library, looks, library.game(gameId), options), options);
}
