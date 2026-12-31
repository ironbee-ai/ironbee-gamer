/**
 * The frozen clock for an Android game: a Frida agent in the game's process that gives it a virtual clock, as the page's
 * frozen clock does a browser game. The game reads its time from libc's `clock_gettime` (Java's System.nanoTime and
 * SystemClock, a native engine's own timer) and from the vsync's timestamp its frame callbacks are handed (Java's
 * Choreographer and the NDK's AChoreographer, both through a `dispatchVsync`): every one of them is moved back by what the
 * clock was held, so the game sees time stand still while it waits for a decision and run for exactly a step's
 * `advanceMs` — at its own pace, frame by frame — and no further. Where SIGSTOP between steps let a game read the time it
 * was stopped (measured on the test game: 8 s of steps played 15.6–18.3 s of game), this plays what was asked.
 *
 * The virtual monotonic time is `min(real - offset, limit)`: `hold()` sets the limit to now; `advance(ms)` moves the offset
 * so the clock goes on from where it stood and raises the limit by `ms`. Every other clock (boot time, wall time) is moved
 * back by the same amount. The hook is C (a CModule): `clock_gettime` is called thousands of times a second.
 */

/** The hook, in C: compiled in the game's process by Frida (TinyCC). */
const CLOCK_C: string = `
#include <stdint.h>
#include <gum/guminterceptor.h>

typedef struct { int64_t tv_sec; int64_t tv_nsec; } ts_t;
typedef struct { int64_t offset; int64_t limit; int32_t active; int32_t only_tid; } vclock_t;

extern vclock_t vclock;
/* Where libart.so is: ART's own time reads (its GC's suspend barrier checks that time has passed while it waits, and
   held, it aborted the app: "Check failed: NanoTime() - start_time >= …") keep the real clock. */
extern uintptr_t art_range[2];
int gettid(void);
long syscall(long number, ...);

/* The threads whose time is virtual: all, or only one (a Unity game's UnityMain: its frame pacer, on other threads,
   waits for time to pass, and held there the main thread waited for good). */
static int virtual_here(void) { return vclock.only_tid == 0 || gettid() == vclock.only_tid; }

static int64_t ns_of(ts_t *ts) { return ts->tv_sec * 1000000000LL + ts->tv_nsec; }
static void set_ns(ts_t *ts, int64_t ns) { ts->tv_sec = ns / 1000000000LL; ts->tv_nsec = ns % 1000000000LL; }

/* Virtual time on every thread. */
int64_t ibg_virtual_all(int64_t real) {
    if (!vclock.active) { return real; }
    int64_t v = real - vclock.offset;
    return v < vclock.limit ? v : vclock.limit;
}

/* Virtual time where this thread keeps it (all threads, or the one). */
int64_t ibg_virtual(int64_t real) {
    return virtual_here() ? ibg_virtual_all(real) : real;
}

/* The vsync's timestamp (the argument after "this"), made virtual in C: the main thread never waits on the agent's JavaScript. */
void ibg_on_vsync(GumInvocationContext *ic) {
    /* On every thread: a frame's time is the game's, whichever thread hands it on (a Unity game's frame pacer does,
       and the game's time followed it there). */
    int64_t real = (int64_t) gum_invocation_context_get_nth_argument(ic, 1);
    gum_invocation_context_replace_nth_argument(ic, 1, (gpointer) ibg_virtual_all(real));
}

/* Batched input (a finger's moves) handed over whole, whatever the frame's time: Android gives a frame only the moves
   up to its time, the frame's time is virtual (behind the real time the moves carry), and the moves waited for good —
   "Waited 5001ms for MotionEvent", BlastOff stopped as not responding. frameTime is consumeEvents' fourth argument;
   -1 consumes every batch (no resampling). */
void ibg_on_consume(GumInvocationContext *ic) {
    if (vclock.active) {
        gum_invocation_context_replace_nth_argument(ic, 3, (gpointer) -1LL);
    }
}

/* An input event's time (ms of uptime) as Unity's GameActivity glue hands it on, made virtual: Unity's Input System
   takes no event whose time is past its own, and held, every touch was in its future (Piggy Bash: a tap never started it). */
void ibg_on_time_ms(GumInvocationContext *ic) {
    int64_t ms = (int64_t) gum_invocation_context_get_return_value(ic);
    gum_invocation_context_replace_return_value(ic, (gpointer) (ibg_virtual_all(ms * 1000000LL) / 1000000LL));
}

/* clock_gettime, hooked around (onEnter/onLeave): what it wrote made virtual on the way out, unless ART called it. */
typedef struct { int id; ts_t *ts; int skip; } call_t;

void ibg_cgt_enter(GumInvocationContext *ic) {
    call_t *c = GUM_IC_GET_INVOCATION_DATA(ic, call_t);
    uintptr_t ra = (uintptr_t) gum_invocation_context_get_return_address(ic);
    c->id = (int) (intptr_t) gum_invocation_context_get_nth_argument(ic, 0);
    c->ts = (ts_t *) gum_invocation_context_get_nth_argument(ic, 1);
    c->skip = ra >= art_range[0] && ra < art_range[1];
}

void ibg_cgt_leave(GumInvocationContext *ic) {
    call_t *c = GUM_IC_GET_INVOCATION_DATA(ic, call_t);
    if (c->skip || c->ts == 0 || !vclock.active || (intptr_t) gum_invocation_context_get_return_value(ic) != 0) { return; }
    if (c->id == 1) {
        set_ns(c->ts, ibg_virtual(ns_of(c->ts)));
        return;
    }
    if (c->id == 0 || c->id == 4 || c->id == 5 || c->id == 6 || c->id == 7 || c->id == 8) {
        ts_t m;
        syscall(113, 1, &m); /* __NR_clock_gettime, CLOCK_MONOTONIC: the real clock, past the hook */
        int64_t real = ns_of(&m);
        set_ns(c->ts, ns_of(c->ts) - (real - ibg_virtual(real)));
    }
}
`;

/** The agent's source, handed to Frida's `createScript`. */
export const CLOCK_AGENT: string = `const cSource = ${JSON.stringify(CLOCK_C)};
const vclock = Memory.alloc(24);
const artRange = Memory.alloc(16);
const libc = Process.getModuleByName("libc.so");
const art = Process.findModuleByName("libart.so");
if (art) {
    artRange.writePointer(art.base);
    artRange.add(8).writePointer(art.base.add(art.size));
}
const cm = new CModule(cSource, { vclock: vclock, art_range: artRange, gettid: libc.getExportByName("gettid"), syscall: libc.getExportByName("syscall") });
const toVirtual = new NativeFunction(cm.ibg_virtual, "int64", ["int64"]);
Interceptor.attach(libc.getExportByName("clock_gettime"), { onEnter: cm.ibg_cgt_enter, onLeave: cm.ibg_cgt_leave });
// The real clock for the agent itself, past the hook (__NR_clock_gettime).
const sys = new NativeFunction(libc.getExportByName("syscall"), "long", ["long", "long", "pointer"]);
const realMono = (id, ts) => sys(113, id, ts);
const scratch = Memory.alloc(16);
const big = (v) => BigInt(v.toString());
const i64 = (b) => int64(b.toString());

function nowReal() {
    realMono(1, scratch);
    return big(scratch.readS64()) * 1000000000n + big(scratch.add(8).readS64());
}
function state() {
    return { offset: big(vclock.readS64()), limit: big(vclock.add(8).readS64()), active: vclock.add(16).readS32() === 1 };
}
function writeClock(offset, limit, active) {
    vclock.writeS64(i64(offset));
    vclock.add(8).writeS64(i64(limit));
    vclock.add(16).writeS32(active ? 1 : 0);
}
let inputHooked = false;
function threadNamed(name) {
    for (const t of Process.enumerateThreads()) {
        let comm = t.name;
        if (!comm) {
            try { comm = File.readAllText("/proc/self/task/" + t.id + "/comm").trim(); } catch (e) { comm = ""; }
        }
        if (comm === name) { return t.id; }
    }
    return 0;
}
const NO_LIMIT = 9223372036854775807n;

// The vsync's timestamp, first after "this": real monotonic time, made virtual as every clock read is — in C (ibg_on_vsync):
// a JavaScript callback here made the main thread wait for the agent's lock each frame, and Android called the app frozen
// ("Waited 5003ms for FocusEvent").
const vsyncs = [];
for (const [mod, sym] of [
    ["libandroid_runtime.so", "_ZN7android26NativeDisplayEventReceiver13dispatchVsyncElNS_17PhysicalDisplayIdEjNS_3gui14VsyncEventDataE"],
    ["libgui.so", "_ZN7android13Choreographer13dispatchVsyncElNS_17PhysicalDisplayIdEjNS_3gui14VsyncEventDataE"],
]) {
    const m = Process.findModuleByName(mod);
    const at = m ? m.findExportByName(sym) : null;
    if (at) {
        Interceptor.attach(at, cm.ibg_on_vsync);
        vsyncs.push(mod);
    }
}

// Batched input handed over whole (ibg_on_consume): android::NativeInputEventReceiver::consumeEvents.
const consumer = Process.findModuleByName("libandroid_runtime.so")?.findExportByName("_ZN7android24NativeInputEventReceiver13consumeEventsEP7_JNIEnvblPb");
if (consumer) {
    Interceptor.attach(consumer, { onEnter: cm.ibg_on_consume });
}

rpc.exports = {
    // The clock held where the game's time stands now.
    hold() {
        const real = nowReal();
        const s = state();
        const current = s.active ? real - s.offset : real;
        writeClock(s.active ? s.offset : 0n, s.active && s.limit < current ? s.limit : current, true);
        return { vsyncs };
    },
    // The game's time runs on for ms, at its own pace from now, then stands again.
    advance(ms) {
        const s = state();
        writeClock(nowReal() - s.limit, s.limit + BigInt(Math.round(ms * 1e6)), true);
    },
    // The game's own time (ns).
    gameNs() {
        return toVirtual(i64(nowReal())).toString();
    },
    // Only this thread's time virtual from now on (a Unity game's "UnityMain"); 0 when there is no such thread. Unity's
    // input events' times are made virtual too (its GameActivity glue in libgame.so).
    onlyThread(name) {
        const tid = threadNamed(name);
        if (tid) { vclock.add(20).writeS32(tid); }
        const game = Process.findModuleByName("libgame.so");
        if (game && !inputHooked) {
            for (const e of game.enumerateExports()) {
                if (/^_ZN5Unity[0-9]+Unity(Motion|Key)EventCallbacks[0-9]+_Get(Historical)?(Event|Down)TimeMillisImpl/.test(e.name)) {
                    Interceptor.attach(e.address, { onLeave: cm.ibg_on_time_ms });
                }
            }
            inputHooked = true;
        }
        return tid;
    },
    // The real clock back (the game goes on from where its time stood).
    release() {
        const s = state();
        writeClock(nowReal() - s.limit, NO_LIMIT, true);
    },
};
`;
