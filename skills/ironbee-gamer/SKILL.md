---
name: ironbee-gamer
description: Playtest a browser game with IronBee Gamer (ibgamer) — open the game's page in a real browser, play it move by move on seeded, repeatable games, and report what happened (did it start, how far it got, the score, a video, whether a seed replays the same). Use this whenever the user asks to test, playtest, smoke-test, QA or "try" a web game or a playable part of a site ("test my game at example.com using ironbee gamer", "does my game still work after this change?", "play my game and tell me what breaks", "record a run of my game"), when they mention IronBee Gamer, ibgamer, Jev or Laya, or when they want a game added to the ibgamer library, a profile written for it, or an existing game trained to play better.
---

# Playtesting a browser game with IronBee Gamer

IronBee Gamer (`ibgamer`) plays a browser game without any help from the game: it opens the page, reads
what the page shows into a small JSON state, and picks every move. The game's clock is frozen between
moves and its randomness is seeded, so a game can be replayed exactly — which is what makes it a test
and not a demo.

Two things describe a game, and you will write both:

- **the game definition** (`game.json`): how to reach, start and measure it — never how to play it;
- **a profile** (`profiles/v1.json`): how to play it — an extractor (raw page reading → state), the
  actions, and the rules.

Then `ibgamer play` plays it, `ibgamer check` says whether a seed replays, and you report.

Read `references/game-and-profile.md` before writing either file: it has every field, and the mistakes
that cost a run. `references/example-word-puzzle.mjs` is a complete worked example.

## 1. Get `ibgamer`

If `ibgamer --help` works, use it. Otherwise build it from source (Node.js 22 or newer; the install
downloads a browser, a minute or two):

```bash
git clone https://github.com/ironbee-ai/ironbee-gamer.git && cd ironbee-gamer
npm install && npm run build
node dist/cli/main.js --help        # the same commands as `ibgamer` (npm link puts that on PATH)
```

Below, `ibgamer` stands for whichever of the two you have. Games you add go to `~/.ibgamer/library`;
set `IBGAMER_HOME` to another folder to keep a test run apart from the user's own library.

A game on the user's machine is tested like any other: start its dev server the way the project does
and use its `http://localhost:…` address. Only `http:` and `https:` pages are opened.

## 2. Look at the page

```bash
ibgamer probe <url>
```

It prints JSON: the canvases (their kind and size), engine globals found, the first lines of text the
page shows, the globals the page's own code added, and `suggested`, the perception adapter that fits
what DRAWS the page.

Then decide how the game will be read. This choice matters more than anything after it:

- **The game's own state** (`adapter: "custom"` with a `read` expression you write) — the sharpest
  way, and the one to prefer whenever you can reach the state from the page: a global the game keeps,
  or the DOM when the game is HTML. If you have the game's source (the user's own game), read it and
  write the expression from it. `suggested` only says what draws the largest canvas: a word game laid
  over a WebGL scene probes as `pixels`, and is still best read from its DOM.
- **A generic adapter** (`canvas2d`, `phaser`, `pixi`, `cocos`, `pixels`) — when nothing of the game's
  state can be reached. Their raw input is large and takes looking at; let `ibgamer train` write that
  profile (step 4, the second way) instead of writing it by hand.

If the state lives in a module the page does not expose and the DOM does not show it, say so: for the
user's own game, a development-only hook (`window.__game = game`) is a one-line change that makes the
game testable, and worth proposing.

## 3. Write the game definition

Write one module with the definition and the profile, and let the bundled script turn it into the two
JSON files (the page expressions, the extractor and the rules stay real functions, not JSON strings):

```bash
node <this skill>/scripts/write-game.mjs my-game.mjs /tmp/my-game
ibgamer library import /tmp/my-game            # --replace to import it again after a change
ibgamer library show my-game                   # what the library holds of it
```

What goes into `game`, in short (the reference has the rest):

- `url`, `goal` — the goal is the game's own instructions as a player is told them: the controls, the
  aim, what ends a game. No strategy.
- `perception` — `{ adapter: "custom", read, format }`: `read` returns small, plain JSON and never
  throws; `format` says in words what it returns.
- `start` — what a player does to begin (a key, a click, waiting), as input steps.
- `score` — an expression returning `{ over, score }`, read for measuring only. `over` is what ends an
  episode before its time is up, so get it right; without it every game runs to its time budget.
- `budgets` — `gameSeconds` per episode. Keep it short for a test (10–60 s of game time).

## 4. Give it a profile

**Write the first profile yourself** — the default for a test. You are the LLM the tool would
otherwise call, and you already know the page. In the same module:

- `extract(raw, memory, info)` turns what `read` returned into a small state of FEATURES: distances,
  what is possible now, what just changed. Never the answer — a field that names an action is removed
  before the rules see it.
- `actions` — up to 32, each an id, a description, and the keys held (or a click, or a held pointer)
  while it is in force.
- `teach(state)` returns the id of the action to take: the rules as code. It has no memory; what a
  rule needs from earlier frames must be a state field the extractor keeps.
- `instructions` — the same rules in words.

The rules do not have to play well to be a useful test. They have to exercise the game: get past the
start, make legal moves, reach the states the user cares about, and end. A profile that plays a short
game to its end is enough to answer "does it work".

**Or let `ibgamer train <game>` write it** — when the game can only be read through a generic adapter,
or when the user wants the game played *well* (a higher score, a version tuned over several rounds).
It calls a coding-agent CLI (`claude` or `codex`, on the user's own login), plays, and keeps a new
version only when it scores higher on the same seeds. It takes many minutes and spends the user's
tokens, so say so before starting it. `--engine rules` trains the rules as code, with no engine to set
up; Laya (local, needs `ibgamer laya setup`) and Jev (hosted, needs `TYPESAFE_API_KEY`) are the engines
for fast live play, not needed for a test.

## 5. Play it

```bash
ibgamer play my-game --engine rules --seed 101 --verbose --record /tmp/my-game-video
```

`--engine rules` plays the profile's own `teach`: instant, local, no key, no model. `--verbose` prints
every decision with the state it was made on (the first 160 characters). The last lines say how each
episode ended and where the video is:

```
  episode 1 (seed 101): score 4 in 1.7 s of game time — game over; 36 decisions (median 0 ms)
mean score 4.0 over 1 episode(s) — video: /tmp/my-game-video/ibgamer-….webm
```

Expect the first run to show a mistake in your own files rather than in the game. Read the decisions
from the top: a state that never changes means the start did not work or the read is wrong; a field
missing from the state was removed as advice; `Unknown key` means a key name the browser's US layout
does not have. Fix, import with `--replace`, play again. The reference lists these.

Useful variations: `--seed <n>` (seeds the game's randomness: the same game every run — without it the
page's own randomness plays), `--episodes <n>`, `--seconds <n>`, `--watch` (never faster than the game's
own speed), `--headed` (show the browser window). For a test, name the seeds you played.

Look at the result yourself before reporting: take a frame or two from the video
(`ffmpeg -sseof -0.5 -i run.webm -frames:v 1 end.png`) and check that it shows what the numbers say.

## 6. Check that it replays

```bash
ibgamer check my-game --seconds 20
```

It plays one seed twice and compares every frame: `the same for all N frames`, or the first frame that
differs and the fields that differ. A game that does not replay is a finding in itself — something in
it runs on real time instead of the game's clock (a worker's timer, a sound's end, a file loaded
mid-play) or draws randomness the seed does not reach.

## 7. Report

Lead with the answer to what the user asked ("does it work?"), then the evidence. Keep what the tool
measured apart from what you conclude from it:

- **What was tested**: the address, how the game is read, what the rules do, the seeds and game time.
- **What happened**: per episode, how it ended (game over, or its time ran out), the score, the number
  of decisions; whether the seed replays; the video's path and what its last frame shows.
- **Findings**: what the game did wrong, each with the step or frame that shows it. Separately, what
  got in the way of testing (state not reachable, keys the tool cannot press) — those are not bugs in
  the game.
- **What was not tested**: a playtest covers the states the rules reach. Say which parts of the game
  they never touched (a later level, the on-screen buttons, touch input, sound).

Do not report a bug in the game until you have ruled out your own definition and profile: most first
failures are a wrong selector, a start step that came too early, or an action id that collides with a
state value.

## Watching it, and keeping it

`ibgamer ui` opens a local web UI (http://127.0.0.1:1986) with the library, a live view of the game
being played and each decision beside it — the thing to open when the user wants to watch or try it
themselves. Its Play button offers Laya and Jev; the rules as code are played from the command line.

The game directory you wrote is the test. To keep it, put it in the user's repository (it is two small
JSON files, or the one module that makes them) and say how to run it again:
`ibgamer library import <dir> --replace && ibgamer play <id> --engine rules`.
