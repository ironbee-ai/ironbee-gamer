# The game definition and the profile

What `scripts/write-game.mjs` takes, field by field, and what goes wrong. The repository's own
reference is `docs/claude-md/` (`adding-games.md`, `playing.md`, `library.md`); `library/*/game.json`
and `library/*/profiles/*.json` are eleven real examples.

## Contents

- [The game definition](#the-game-definition)
- [Input steps: `start` and `resume`](#input-steps-start-and-resume)
- [The clock](#the-clock)
- [The profile](#the-profile)
- [What goes wrong](#what-goes-wrong)

## The game definition

`game.json` holds only data: how to reach, start and measure the game.

| Field | What it is |
|---|---|
| `id` | The game's folder in the library: lowercase letters, digits and dashes. |
| `name`, `description` | For people. |
| `url` | The page, `http:` or `https:`. A `#fragment` is kept. |
| `goal` | The game's own instructions, as a player is told them: controls, aim, what ends a game. Every decision is asked under it, and a training starts from it. No strategy. |
| `perception` | How the page is read: see below. |
| `viewport` | `{ width, height }` of the page. |
| `bootMs` | Game time the page boots in before the first start step (default 2500, at most 30000). A page that loads a lot wants more. |
| `start` | What a player does to begin: a list of input steps. |
| `resume` | The same shape, run whenever the score expression reports `waiting: true` (a level's end screen that asks for a click). |
| `score` | `{ expression, label, max? }`, or `{ fromState: true, label }`. |
| `clickTarget` | CSS selector whose box a click lands on (default: the first canvas). Set it for a game that is not a canvas. |
| `animationClock` | `true` for a game that MOVES things with CSS animations or transitions: they then run on game time. Leave it off when CSS only decorates, or when the start waits for a CSS animation to end. |
| `pageStyle` | CSS added once the page has loaded, to hide what is not the game in the video. Looks only. |
| `seedable` | `false` when seeding `Math.random` does not reproduce a game. |
| `budgets` | `{ gameSeconds, episodes }`: game time per episode, and how many. |
| `trainSeeds`, `testSeeds` | The seeds versions are compared on (defaults exist). |

### `perception`

- `{ adapter: "custom", read, format }` — `read` is ONE page expression returning the raw input;
  `format` describes it in words. Optional `script`: a file in the game's directory, installed before
  the page's own scripts run (to hook something the page hides).
- `{ adapter: "canvas2d" }` (a 2D canvas, every draw recorded), `"phaser"`, `"pixi"`, `"cocos"` (the
  engine's objects), `"pixels"` (the largest canvas as a small colour grid; `grid: { width }`).
  `phaser` also takes a `read`: `window.__ibgamer.phaser.game()` is the running game.

Rules for a `read` expression:

- It runs after every step: keep it cheap, and return plain JSON under 20,000 characters.
- It must not throw. Wrap it in `try { … } catch (e) { return { ready: false, error: String(e) } }`
  and return a shape that says "not there yet" while the game loads.
- Return facts, rounded numbers, short strings. What the rules need is computed in the extractor.

### `score`

`expression` is a page expression returning `{ over: <boolean>, score: <number> }` (and
`waiting: true` between rounds). It is read for measuring only — the rules never see it, so the state
needs its own way to tell that a game ended. `max` is the most a game can score.

`{ fromState: true }` uses the state's own `over` and `score` instead. Prefer an expression: a
self-reported score can be wrong in the same way as the extractor.

A score expression that throws reads as 0 and not over. A score that stays 0 when the video shows the
game being played is this.

## Input steps: `start` and `resume`

Each step is an input, then time:

```js
{ press: ['Space'] }                    // pressed and released
{ hold: ['ArrowRight'] }                // held from now on; a later step's `hold` replaces it
{ click: true }                         // the click target's centre
{ click: { x: 0.5, y: 0.8 } }           // a point, as fractions of the click target's box
{ holdFrom: "<page expression>" }       // keys named by the page, for a menu drawn from the seed
{ waitMs: 2000 }                        // REAL time, the clock frozen (at most 20000)
{ advanceMs: 700 }                      // GAME time
```

`waitMs` and `advanceMs` can sit on the same step as an input; the wait comes first. A game that needs
no input to begin still wants a step that lets it settle: `[{ waitMs: 2000, advanceMs: 1000 }]`.

Key names are the browser's (`Space`, `Enter`, `ArrowUp`, `KeyA` or `a`, `Shift`). Only keys of a US
keyboard can be pressed: a character outside it (`İ`, `ş`, `ñ`) stops the run with `Unknown key`. A
game that needs one is played through its on-screen buttons — a `click` at the button's place.

## The clock

The page runs on a frozen clock. After the boot, time moves only when a step runs game time, so a slow
decision costs the game nothing and a seed replays frame for frame.

- Timers, animation frames, `Date.now()` and `performance.now()` follow game time. The game's date
  starts at 2026-01-01 00:00 UTC — a clock the page shows will read `00:00`.
- CSS animations and transitions run in REAL time unless `animationClock` is set. That is why a start
  that waits for an intro animation uses `waitMs`.
- A web worker's timers, sound, and anything the network delivers after the boot run in real time
  whatever you do. A game that depends on them will not replay exactly; `ibgamer check` shows where.
- Every episode is a fresh page load with cookies and storage cleared: a saved high score or a
  "tutorial seen" flag never carries over.

`tickMs` is the game time between two decisions (with the clock paused, 32 ms at least).
`decideOn: "change"` instead holds an action until the state changes (at most `maxHoldMs`) — for
turn-like games where nothing happens between moves.

## The profile

`profiles/v1.json` is how the game is played.

### `extract(raw, memory, info)`

Turns the raw input into the state. `memory` is an object kept between the frames of one game (empty
at its start); `info.nowMs` is the frame's game time. It runs in a sandbox: plain JavaScript, no
imports, no Node, no `eval`, 200 ms a call, and only JSON goes in and out.

Write FEATURES, not answers: "the gap is 40 px away and 12 px above" rather than "jump". The state is
all the rules ever see, so anything a rule depends on — including what changed since the last frame —
has to be a field.

### `actions`

1 to 32 of them: `{ id, description, keys? | click? | pointer? }`.

- `keys` are HELD while the action is in force. An action chosen again keeps its keys down — it is not
  pressed twice. To press the same key twice, an action that holds nothing has to come between.
- `click` clicks once when the action is chosen; `pointer` holds the mouse button down while it is in
  force. Both take `true` (the click target's centre) or `{ x, y }` fractions.
- Always include an action that does nothing (`{ id: 'wait', keys: [] }`).
- An `id` is letters, digits, `_` and `-`, 40 at most. Make ids that no state value will ever equal:
  `key-a`, `move-left` — not `a`, `left`.

### `teach(state)`

Returns an action id: the rules as code, what `--engine rules` plays. It has no memory and runs in the
same sandbox. An answer that is no action id leaves the last decision in force.

### `instructions`

The same rules in words, with what each state field means. Jev reads them at every decision; a
training starts from them.

## What goes wrong

Nearly every first run fails for one of these. Rule them out before calling anything a bug in the game.

**A state field is missing.** A field that names or recommends an action is removed before the rules
see the state. That is any string VALUE equal to an action id (compared without case), and any KEY
that looks like advice: `advice`, `recommended…`, `suggest…`, `should…`, `bestAction`, `nextAction`,
or exactly `action`, `choice`, `decision`, `answer`, `todo`. A word game whose action ids are the
letters loses its `draft` field the moment the draft is a single letter. Keys containing `last`,
`previous`, `current`, `heading`, `direction`, `facing`, `moving`, `state` or `status` are treated as
facts and kept.

**The state never changes.** The read is looking at the wrong thing, or the game never started: the
start step came before the page was ready (raise `bootMs`, add a `waitMs`), needs a click on something
other than the first canvas (`clickTarget`), or needs a key the game listens for on another element.
Print the raw input while you find out: temporarily return `{ raw: JSON.stringify(raw).slice(0, 140) }`
from the extractor and play with `--verbose`.

**A key is typed once instead of twice, or never lands.** Keys are held, not tapped. Alternate with a
do-nothing action: keep a counter of frames since the state last changed in `memory`, expose its
parity as a field, press on one beat and let go on the other. The worked example does exactly this.

**`Unknown key`.** The key is not on a US keyboard. Click the game's own on-screen key instead.

**`the script uses import`.** The word `import` appears somewhere in the extractor or the rules — in a
comment counts. Reword it.

**The game ends at once, or never.** `score.expression`'s `over` is wrong: true on the menu, or never
true. An episode that ends `budget reached` with a game-over screen in the video is the second.

**A different game every run.** `ibgamer play` seeds the game only when told to: pass `--seed <n>` and the
same game is played each time (`ibgamer check` always seeds). If two seeds give the same game, or one
seed gives two, the game's randomness does not come from `Math.random` or `crypto` on the page — or
`ibgamer check` will say which field went its own way.

**The loading screen is not in the video.** The recording starts after the first load. Take frames
from the middle and the end.
