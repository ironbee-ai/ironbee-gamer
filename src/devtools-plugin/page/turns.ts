/**
 * Keeps a page that fires timers without end from holding the frozen clock up. After every timer it runs, Playwright's
 * clock gives the page a turn of its own event loop through the browser's `setTimeout`, which the browser makes at least
 * 4 ms long once they follow one another. A game has a few timers a frame; a page whose timer comes due every
 * millisecond (a delay past what a timer can hold, 2^31 ms, is none at all: a site's session ends on the server's date,
 * far from the frozen one) has hundreds: a frame of 16 ms took 3 s, and its boot never ended.
 *
 * The first turns of a frame stay the browser's own: what answers a game in real time (a worker, a decoder) has the time
 * it had. Past them a turn is a message, which waits for nothing. The clock's own helper is Playwright's (`_embedder`), so
 * every access is guarded: a Playwright without it keeps its turns as they are.
 *
 * Handed to Playwright as a function: its source is sent to the page, so it must not reference
 * anything outside itself.
 */

export function installQuickTurns(): void {
    try {
        const FRAME_MS: number = 16;
        const REAL_TURNS: number = 8;
        const clock: any = (globalThis as any).__pwClock?.controller;
        const embedder: any = clock?._embedder;
        if (!embedder || typeof embedder.setTimeout !== "function" || embedder.ibgamerTurns) {
            return;
        }
        embedder.ibgamerTurns = true;
        const setTimeout0: any = embedder.setTimeout.bind(embedder);
        const channel: MessageChannel = new MessageChannel();
        const waiting: (() => void)[] = [];
        channel.port1.onmessage = (): void => {
            waiting.shift()?.();
        };
        let frame: number = -1;
        let turns: number = 0;
        embedder.setTimeout = (task: () => void, timeout?: number): any => {
            const ticks: unknown = clock._now?.ticks;
            if (timeout !== undefined || clock._realTime || typeof ticks !== "number") {
                return setTimeout0(task, timeout);
            }
            const now: number = Math.floor(ticks / FRAME_MS);
            turns = now === frame ? turns + 1 : 1;
            frame = now;
            if (turns <= REAL_TURNS) {
                return setTimeout0(task, timeout);
            }
            let wanted: boolean = true;
            waiting.push((): void => {
                if (wanted) {
                    task();
                }
            });
            channel.port2.postMessage(0);
            return (): void => {
                wanted = false;
            };
        };
    } catch {
        // no clock to speed up
    }
}
