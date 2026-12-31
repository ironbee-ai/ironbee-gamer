# Training (src/train/)

`Trainer.train({ gameId, decider?, iterations, gameSeconds?, seeds?, parallel?, workDir, recordDir?, signal?, hooks })`.

**What decides while training** (`Decider`):
- `engine` (default): Jev plays the games and reads the instructions — the rules in words. A kept version
  keeps its parent's `teacher` only while its extractor, actions and instructions are the parent's: the
  teacher never played it, and one written for another state would be distilled unchecked (the teacher
  writer writes a new one where one is needed). The tuner is not shown the teacher then, and one in its
  reply is ignored: copied back over a new extractor, it would have passed for rewritten. One in the
  setup's reply is ignored too: never checked, the distiller would teach with it as it is.
- `rules`: the profile's `teacher`, `teach(state)` — the rules as code — plays; instant, so an evaluation
  takes seconds instead of minutes. The setup and tune prompts then ask for the teacher too (it has no
  memory: what a rule needs from earlier frames must be a state field; categorical fields preferred,
  since a small model learns the state) and give it its time: the sandbox's limit a call
  (`CALL_TIMEOUT_MS`, 200 ms; a call past it fails as a throw does) and a tenth of it to aim for
  (`TEACHER_TIME`, the teacher writer's prompt too). A best version without a teacher gets one first
  (`TeacherWriter`, checked against the engine's logged decisions for that version when there are some,
  as the distiller's; made active as the versions training keeps are). A candidate whose teacher fails on
  a state of its games — it throws, or answers no action: the last decision stood there, and distilled,
  that state would never be labelled — is not kept (logged as `playing it failed`; the tuner reads why,
  and each episode's `invalidAnswers` with the first error). A frame with no state (the page read or the
  extractor failed) is not the teacher's: the player never asks about one, so it is an extractor error
  (`extractErrors`, the first in `firstExtractError`, both in the log and the evidence), not a failure —
  one read error per game once turned away a candidate playing 30 against 10; the prompts say so. This is the path to Laya: train
  with `rules`, then distil.
  The UI trains with `rules` when Laya is the chosen engine, with `engine` when Jev is. The CLI's `train --no-check`
  takes `--decider`; Train with something to check is docs/claude-md/improve.md.

**For real-time play** (`realtime`, `latency`; CLI `train --no-check --realtime --latency <ms | min-max>`; the UI's
Train with the clock running while the game is not played live yet — the setup checklist's **Train for real time**,
and the add-a-game wizard's box — Laya (the CLI's `--engine rules` too), refused for Jev, whose hundreds of ms no game is played
live with): every game
is played with the clock never paused, the rules decider answering late as the engine that will play
does. The UI trains simulated (below) at `LIVE_LATENCY` (45–90 ms: Laya's answer and the frame's step, held to
its floor, on a quiet machine and a busy one — 45–60 before 2026-10-02), from the active version — nobody picks a number.
Live training (`live`) spreads its games' floors over the same range (`liveFloors`: from the version's floor to 90 ms),
and so do live DAgger rounds' student games. A range (`250-600` for a hosted engine) gives each game its own latency — from its seed — which
drifts across the range during the game (`latencyAt`: a ~20 s swing), because an engine's time differs
from game to game and changes as it speeds up or slows down; the prompts say so and tell the tuner that
a decision acts `info.lagMs` (the current lag, measured) after its frame, so the extractor computes
time-critical features as of then, for any lag (with lagMs 0 the state is what the frame shows). A candidate that beats the best in real time is played with the clock paused too:
one that is no worse there than the version training began from serves both clocks and is kept as any
other. The bar stays where training began — a kept version that happened to play better paused does
not raise it (it once turned away a candidate playing Flappy exactly as the starting version did, 32.3
against a kept 32.7). One that plays paused worse is **kept for real time only** (`liveOnly: true`, never
made active; logged `=> vN saved for real time only: …`, and the tuner reads it in the history): some
games want another game played live — Tetris's candidates played 61.5 rows live against 30.5 but 49
paused against 69.5 (measured in rows then, before the game's own points), the time the pieces take to fall weighing differently — and turning those away
lost the better live player. Training goes on from it, and a later candidate that plays both clocks
well is kept and made active as ever. The live clock plays a live-only version (a built-in game's
config pins it; a game with no configs earns it: docs/claude-md/adding-games.md), the active version
the paused one; a training for Laya teaches Laya the version kept — a live-only one with the lag —, the setup
checklist's **⚡ Distill vN for live** the live one when it has no Laya yet (`POST /api/runs` with `version`).
**For the engine chosen** (`trainFor`, src/train/train-for.ts; the UI's Train, `train --engine`): Jev — Jev
deciding; the rules (the CLI's `--engine rules`; no longer an engine the UI offers) — the rules deciding; Laya — the rules deciding, then a distillation of the version kept
(none when training kept none); Laya with no model of the version it is to play (`layaToTeach`: the active one, for
real time the one its live config pins) is taught that version alone, nothing trained. Its `results` are the paused scores, with `results.realtime` beside them — the
unseen seeds' among them (`results.realtime.test`: training plays those in real time too, to decide) —
and `results.test`, the unseen seeds with the clock paused, as every version has them: a kept version (and
a starting one with no record yet) plays them once more paused, three quick games, for the record only
(`ibgamer measure` measures `test` again and keeps `realtime.test`). A version kept for both clocks is made active unless training
started `--from` another than the active one.

**Notes for the trainer** (`note`; CLI `train --note "<text>"`; the UI's **Notes for the trainer** beside
Train and in the add-a-game wizard, remembered per game on the browser): what the person training the
game saw it do, or wants it to do — "it never drops the long bar into the empty column on the right" —
told to the trainer in its every prompt, setup and tuning alike (`userNoteRule`, at most
`MAX_USER_NOTE_CHARS` = 2000 characters), and logged at the start. They shape what Jev reads (the
instructions, with `--decider engine`) and what Laya learns (the rules as code, with `--decider rules`)
alike. They change neither how a version is judged — it is kept only when it scores higher, so notes the
measure does not reward are tried and turned away, the log saying so — nor the division of labor.

**Real time simulated** (`simulated`; CLI `--realtime --simulated`, `--latency` defaulting to `LIVE_LATENCY`
there): the same training, every game on the paused clock — each decision lands `latency` after its frame in
GAME time (`simulatedLag`, the player running the game on meanwhile; the rules answer at once). Real real time
does not replay (Flappy's Laya: 34 one run, 15 the next), so candidates were kept or not on noise; simulated,
every run gives the same score, and faster (no waiting). Over a range, each seed is played at its **low end,
middle and high end** (`lagPoints`: 45, 53 and 60 ms) and a version is measured over all those games — the
candidate's, its unseen seeds' too; one game per seed drifting somewhere in the range kept Infinite Mario v4,
whose rules lost seed 202 at 45 and 50 ms and won it at 55 and 60, and lost 3003 at 50–60 ms: live, the lag is
wherever the engine's time puts it (its v6, trained on the lag points on 2026-10-01, wins all nine games). Each game's `lagMs` is in the tuner's evidence, a failure window replays at
its own lag, `results.realtime.scores` hold a seed's mean over its points and `results.realtime.lagPoints` the
points (ibgamer measure plays them again). Not with `--plan` (plans run on the wall clock). The tuner is told
the lag the games are played at (`latency`, whatever decides) and that a decision comes every max(tickMs, lag):
decideOn "change" and maxHoldMs count only with the clock paused.

**Live, as played** (`live: { minLagMs, gamesPerSeed }`, with `realtime`, not `simulated`; Train's fix for the running
clock — docs/claude-md/improve.md): every seed played `gamesPerSeed` times for real, one game at a time, the rules
answering at once and the inputs held to `minLagMs` (the live floor) — as a live config plays them. A version loses
live what simulated real time never shows (a decision's own time varies there); a version is measured over all those
games (a seed's score their mean), the tuner told so (`realtimeRule`), the seeds it is never shown played paused (live
games vary too much to hold a version to them) and recorded as `test`.

**In plans** (`plan`; CLI `--plan <n>x<ms>`, with `--realtime`): the versions play in plan mode
(docs/claude-md/playing.md) and keep `plan`; the rules answer each moment from its predicted state
(`RulesTeacher`: `slotK` → `game.slots[K-1]`), late as set by `--latency` (e.g. 250-600 for Jev); the
prompts tell the tuner to predict each moment from `info.slots` / `info.pending` / `info.nowMs` and how a
plan is played. The paused floor applies as for `--realtime`.

**Seeds it never sees** (`testSeeds` in game.json or the options; default 1001, 2002, 3003): the best
version is measured on them at the start and a candidate that beats it on the training seeds is played
on them too — kept only if it plays them no more than 1 % worse (`UNSEEN_TOLERANCE`, of the best's mean:
a point on one seed is noise — a candidate playing 1266 against 494 was turned away for 859.0 against
859.3 there, 35 against 36 on one seed; a best of 0 allows nothing worse). Before one is turned away for it, the best
plays them once more (`unseenAgain`): the same scores, and it is; others — a game that does not replay —, and the
candidate plays them again too, both judged on all their games (a bike's better version, half the falls, was turned
away on three games by luck, 2026-12-30). Nothing of those games reaches
the tuner (no windows, no screens: `scoreOn`); a rejected candidate's history note says why ("… it played
X against Y (more than 1 % worse) — rules fitted to these games rather than to the game"). The floor: random play (`RandomPlayer`, a seeded random action a decision) on
the training seeds, measured for the starting version and again for each version kept, with its own
actions and timing. Both are recorded (`results.test` — in real-time training `results.realtime.test` too —
and `results.random`); the distiller places Laya between random play (0 %) and its teacher (100 %). A
stop during any measurement records nothing of it: partial scores are never a version's results, and a
candidate they would decide is not kept. A candidate's game that fails (a DevTools timeout, an engine
outage) — on the training seeds, paused, on the unseen seeds or for its floor — fails the iteration
(`playing it failed`), not the training.

**From another version** (`fromVersion`; CLI `--from <n>`): training starts from that version instead
of the active one, and the versions it keeps are saved without being made active.

**A top score** (`game.score.max`, e.g. Doodle Climb's 100 % of the tower): a game that ends there was won (no
failure window), and training stops once the best version's mean reaches it.

1. **Setup** (no profile yet): open the game, run its start (as the player sends it, `inputSteps`: the keys
   a `holdFrom` step names are let go before the watch — held, the samples would be of a game play never
   shows), WATCH it (8 raw inputs 100 ms apart, no
   input: what moves by itself, before a blind poke can end the game — Pop the Lock dies on its first
   stray click), screenshot, then sample 24 raw inputs 250 ms apart with blind pokes (click, Space,
   arrows) and a second screenshot (`screenshot-play.png`). A sample summary (`watching` + `blindPlay`;
   canvas2d: a sprite catalog + crops; Phaser: object kinds + dumps) goes into the work dir and the
   library's `samples/`, and the setup prompt asks for `{ extractor, actions, notes, tickMs, setbackWhen }`. v1 =
   generic instructions + the notes (`origin: setup`), its tickMs rounded and clamped to 32–500 (the paused clock's shortest tick,
   docs/claude-md/playing.md, to half a second: a shorter one is not played with the clock paused). The
   extractor must run on at least one sample. With the rules deciding (`teacher` asked for too), the teacher
   is checked before it plays, as the teacher writer checks one: it must compile and answer every state the
   extractor made of those samples (guarded, as a decider gets them) — one repair round
   (`TeacherWriter.checkedOnSamples`: the teacher prompt with the errors and the states), else no v1.
2. **Measure** the best version on the seeds (one game per seed, in parallel DevTools sessions; the
   first is recorded → live view; every game opens with the game's custom perception script when it has
   one). Episodes that ended in game over give failure windows, saved in the library (`v<N>-seed<S>`),
   each once: a best version tuned on again saves none anew. End screens go to `shots-<label>/`
   (`v<N>`, `it<i>`, `…-paused`; no spaces, as the UI serves a run's files by a path pattern), each named
   for its game's seed (`episode-1-seed<S>-end-…`): the screenshot tool names a file only to the second,
   and games played at once ending in the same second overwrote one another's.
   Then the best version is played **deciding more often** (`decidesMoreOften`, `finerTick`): its tick halved in whole
   frames, 32 ms at least, nothing else changed, and halved again while that plays better; saved as a version of its own
   when it beats the best on the training seeds and holds on the unseen ones. A decision's keys are held for the whole
   tick, so a long tick can only correct too much and too late, whatever the rules say: a bike leaned left and right on a
   straight road at 64 ms (measured 2026-12-30), and no score told the tuner why. Only with the clock paused, the rules
   deciding, `decideOn: tick` and iterations to train. Both prompts say what a tick does to control (`FINE_CONTROL`).
   **Setbacks** (src/play/setbacks.ts, `Profile.setbackWhen`): what goes wrong while the game goes on (a fall, a life
   lost, a hit). Failure windows came only from games that ended, so a game that puts its player back on its feet showed
   the tuner none: a bike that rode into oncoming cars trained with "0 failures" (measured 2026-12-30), and no rule was
   ever written for it. `setbackWhen` is an expression over `state` and `raw`: true while one happens, or a number that
   goes up with each; `"false"` where every mistake ends the game. Nothing in the code says what a setback is in a game:
   the trainer writes it from the game's own data, with the setup's reply, or once before the measuring for a version
   that has none (`findSetbacks`, `setbacks-prompt.md` / `setbacks-reply.txt` in the work dir; no usable answer: trained
   without), and the tuner may correct it (one that does not compile leaves the best's). Watched only while collecting:
   those within 1.5 s are one, all are counted (`setbacks N` in the log), the first 3 of a game are kept with the
   decisions up to 4 s before and the raw frames, and 6 of an evaluation are shown to the tuner and saved as windows
   (`v<N>-seed<S>-setback<K>`). A window is 70 frames or 4 s, whichever is more. They are evidence, not the measure: a
   version is still kept by its score.
   **Practice** (`practiseBest`, src/train/practice.ts, knobs.ts, practice-worker.ts): a trainer reads code and writes
   rules well, but the numbers in them (how much room to leave, from how far to brake) it guesses, and a training plays a
   version a handful of times, too few to tell one number from the next. So once a training, the games just measured are
   kept frame by frame (`collect.frames`), the code of the page the game is PLAYED on is collected (after the game's start:
   the page it was added by may be a menu that leads there), and the trainer writes the game's moving parts as a simulation
   (`createSim(raw, random)`: `step`, `raw`, `score`, `over`) and the rules again with their numbers named in a `KNOBS`
   object (`practice-prompt.md` / `practice-reply-<k>.txt`). Nothing of it is taken on trust:
   - `decisionTime`: rules that take over 2 ms a decision (a deep search each time) cannot be played some hundreds of games
     in the time, so the trainer is asked to write them faster too;
   - `sameDecisions`: the rules written again must decide as they did;
   - `checkGround`: from real frames, with the decisions made there, it must come to the state the game came to a second
     later (median skill 0.5 over the state's fields against "nothing changes", at most a quarter of them below 0: a median
     alone let an obstacle moving the wrong way pass), and the rules must score within twice and half of what they do in the
     game. Two repairs, told what is off; then, or where the trainer says it cannot be written (`sim: null`), the training
     goes on as before;
   - `searchKnobs`: each number alone at 0.5 to 2 times itself, then sets of numbers around the best (cross-entropy, never
     past 3 times), for 2 minutes on half the machine's cores (worker threads; no environment is passed to them), every
     play from a real start **to the end of the game's time**: chosen on 15 s of 60 they took what was near and played worse
     (measured 2026-12-31). A setback costs 3 s of score. Judged on starts the search never saw, two standard errors better;
   - the real game last: old and new numbers over the training and the unseen seeds together, twice where they are close
     (`farApart`) and the game does not replay. Kept as a version of its own (`origin: practice`); else the simulation is not used again in this training.
   The simulation stays with the game (`practice-sim.js`, not shared: it is written from the game's own code) and is checked
   again by the next training before a new one is asked for. While it holds, the tuner is told to name its numbers
   (`NAMED_NUMBERS`), and every version it writes is practised before it plays (`practiseCandidate`; kept as written where
   nothing plays better or its regression tests fail). Only with the rules deciding every tick and the clock paused.
   Measured 2026-12-31 on three games: the simulation ranked a bike's four versions and a brick game's two as the real
   games had; the bike's search found, twice from scratch, that it left oncoming cars twice the room it needed, and over ten unseen
   seeds the real game went from 9,330 to 13,602 (eight of ten better). The brick game's numbers were near right already:
   nothing was gained there, and the real game is what said so. A game that already never fails gains nothing either.
3. **Tune**: the tune prompt carries the best version and its evidence (last 25 decisions per episode,
   ~6 samples, its setbacks with what led to them, extractor errors and invalid answers each with the first error, end-screen paths, novel sprites with crops), the
   latest rejected candidate and why it was not kept, the history, the windows and the existing tests.
   The reply (`instructions,
   extractor, actions, decideOn, tickMs, maxHoldMs, askWhen, setbackWhen, newTests, changes`) must validate and compile (its
   tickMs rounded and clamped as the setup's: a 40.4 or a 16 is no reason to fail an iteration — a candidate that
   names none takes the best's, as it is played with the clock paused, so one kept from a 16 ms version says 32; the
   prompts give the floor and why); every
   regression test (old + new) must pass offline — one repair round with the failures and the failed
   attempt (the existing tests cannot change, its own new ones can), else the iteration fails. A test
   whose decision is an answer that is no action, its teacher failing on the state or a state too large for
   the engine fails; an engine that cannot be reached (no connection, HTTP 401 or 5xx after the client's
   retries) fails the iteration with that error and no repair round — the tuner was once sent one for tests
   that failed only because no decision came.
4. **Accept** only if the candidate's mean beats the best's on the same seeds (a candidate is drafted —
   and its games reported — under the number it would be saved as, after every version there is): saved
   with `tests = best.tests + newTests`, `results`, `parent`, `note = changes`. Two failed or rejected
   iterations in a row stop training — unless the person wrote notes for the trainer: then every iteration asked for is
   tried (what they ask for often takes more than two tries to score higher).

**Which LLM the trainer is** (src/train/trainer-cli.ts): a coding-agent CLI on its own login, one choice for the whole
app — not a game's. The UI's **Trainer** pill (it names the model) opens it: the CLI (`TrainerProvider`: the Claude Code
CLI, the Codex CLI; one not installed is listed so) and one of its models (Claude Code's aliases haiku / sonnet / opus /
fable, Opus the default; Codex's as it lists them on this machine — `<CODEX_HOME>/models_cache.json`, its newest Sol
the default, its own default alone when it never ran), with what each reads of the machine, and its **effort** — how
hard it thinks before it answers: Claude Code's `--effort` (low, medium, high, xhigh, max), Codex's reasoning effort
(`-c model_reasoning_effort="…"`: the levels it lists for the model, whose own default the dialog names); none chosen
is the CLI's own default. Lower answers sooner, and a call over its time limit is lost whole (below). `GET
/api/trainer`, `POST /api/trainer { provider, model, effort? }` (400: no such provider, a model its CLI does not list,
an effort the model does not take; 409: a run is in progress — a training is one trainer's work — or the environment
names the trainer). The choice is kept in `<home>/settings.json` (`trainer`), read by `loadConfig`, so `ibgamer
train` asks the same one; `IBGAMER_TRAINER_PROVIDER` / `IBGAMER_TRAINER_MODEL` / `IBGAMER_TRAINER_EFFORT` win over
it (`fromEnv`: the dialog is shown locked). The pill names the model and the effort chosen ("Trainer · Opus 5.5 ·
medium"). Claude Code's
names are aliases, each its family's latest model, and the CLI has no list of them — but a run says its model at its
very start (the stream's `system` / `init` event: `streamModel`). So the CLI is asked: a run begun for each alias in
an empty directory with no tools and ended once it has said (`claudeModelFor`; all four at once in 0.7 s, measured
2026-10-06, nothing answered), when the dialog opens with an alias not known yet or last asked a week ago
(`aliasesDue`, `POST /api/trainer/models`); and every trainer call notes the model it ran with too. What they stand
for is kept in the settings file (`trainerModels` by alias, `trainerModelsAt`), and shown as a person reads a model's
name, read off its id (`modelDisplayName`: `claude-opus-5-5` is "Opus 5.5", `claude-haiku-4-5-20251001` "Haiku
4.5"; no version is written into the code): the pill "Trainer · Opus 5.5", the list "Opus 5.5 (default)", the id
beside it in the dialog. Every call —
setup, tuning, the teacher writer, the page reader — goes through `askTrainer`. The prompts and the JSON asked for are
the same for both: what differs is how each is run and how its answer is read.

**The score, as the trainer is told it** (`scoreRule`, src/train/prompts.ts, in the setup and the tune prompts): a score
expression reads the game out of the trainer's sight ("you never see that reading as a state field"); a score from the
state (`fromState` — an Android game without a screen-read score) is the extractor's own `score` and `over`, and the trainer is told so: a state
that never says over plays out its budget as if it never lost, and a score never counted ties every version at 0. Until
2026-10-21 every game was told the first, and Hopper's first version trained on Android reported neither: 0 in every game. An Android game with no score expression gets one before its training starts: the trainer reads it off the screen's text
once (`ScoreReaderWriter`, docs/claude-md/android.md), saved in game.json with `ocr: true` — then the first holds.

**The trainer's time limit** (`IBGAMER_TRAINER_TIMEOUT_MINUTES`, 30): one call is one run of the CLI, and one cut off
at its limit is lost whole — no session is kept, and an answer not finished is none (a tuner with no losing game to
fix thought for 30 minutes and wrote nothing, in Flappy Bird's training and in Breakout's, 2026-10-05/06). So the
trainer is told: every prompt ends with its limit and how to budget it (`timeLimitRule`, appended by `askTrainer`,
so the prompt kept in the work directory is without it). A call cut off is a `TrainerTimeoutError` (its limit in
minutes; a call stopped by the run's Stop is not one), its message saying how far it had got by its stream — "it was
still reading and thinking: none of its answer was written", or "its answer was cut off part way" (`cutOffAt`) — not
the stream's last line. A tuning cut off counts as a failed iteration, as before; its history note says so in words,
and the next attempt's prompt opens its task with **YOUR PREVIOUS ATTEMPT RAN OUT OF TIME** — nothing of it kept, the
same limit again, decide sooner and make the one change it is most sure of. A run's progress says "the tuner ran out
of time (30 min)".

**A request Claude declines** (`TrainerRefusedError`): its provider's safety check can stop an answer, before any of it
or part way. It is told by the events the CLI itself sends (`refusedIn`: the stop reason `refusal`, the CLI's own
`model_refusal…` notice), never by words in a reply or in a file it read; an answer that still holds its JSON object
counts as one (another model may have given it). It is asked once more,
word for word: the check does not judge the same words the same way every time (one declined on 2026-12-31 was answered twice
after). Declined again, a training stops there.
The best version stays, the log says "the trainer refused: …", the rounds left are skipped, and the game's page says
that it is not a fault of the game or of Gamer; what the check took the request for is named after it, when the CLI
says (`api_refusal_category`). No declined request is reworded to be asked again. The two seen (2026-12-30 and 31) were
both the tuner's; the one whose category was kept was `reasoning_extraction`: a request taken for one for the model's own thinking, by a reply field named
`analysis` ("what went wrong…") and a list of questions to study. Anthropic's advice for that category is to ask for a short
summary of what was done instead, which is all that was ever used: the reply's `changes` is a release note of the version.

As the Codex CLI (src/train/codex.ts): `codex exec --skip-git-repo-check --ephemeral --ignore-user-config
--ignore-rules --sandbox read-only --color never -o <file> [-m <model>] [-c model_reasoning_effort="<effort>"] -`, prompt on stdin, cwd = the work dir,
environment = `childEnv()` (with `CODEX_HOME`, where its login is). Its answer is its last message, which the CLI
writes to a file outside the work directory. None of the user's Codex configuration is loaded (its MCP servers, hooks
and rules stay out of a training), nothing is saved, and the sandbox writes nothing and reaches no network — but it
reads any file this user can, where Claude Code's Read is allowed for the work directory only: a prompt carries text
the game page drew, which could talk it into repeating a file in what it writes (a profile's rules reach a hosted
engine and a shared library). The dialog says so. Checked live 2026-10-06 (codex-cli 0.160.0): a text file and a
picture of its work directory read and answered in 13 s; the page reader on a 2D-canvas game written and checked on
the page in under 2 min.

As the Claude Code CLI (src/train/claude.ts): `claude -p --output-format stream-json --verbose --include-partial-messages --model <m>
[--effort <level>] --tools Read --allowedTools Read(//<workDir>/**) --strict-mcp-config --no-session-persistence`,
prompt on stdin, cwd = the work dir, environment = `childEnv()`. Its stream says something every second or two, thinking
too; silent for `TRAINER_SILENCE_MS` (4 min), its connection is dead: the call is stopped and asked once more. Its answer is the text of every
assistant message after its last tool call, joined (`finalReply`): a long answer (an extractor and a
teacher that searches) is cut at the model's output limit and goes on in the next message, and the
CLI's final `result` held only that tail. The JSON in it (`parseJsonObject`) is the largest top-level
balanced object that parses, braces counted as JSON reads them (not inside strings, escapes skipped): prose
before or after it with braces of its own ("the state now has {dx, air}") is dropped, and an answer that does
not parse fails with its own error (one that never closes, cut off, as "no complete JSON object"), never
passing off an object nested in it. A brace that never closes and opens as an object does (`{"key":`, a
key and its colon) is the answer cut off: nothing inside it is taken — the scan for the next brace goes on
in its strings, where an extractor's `memory.seen || {}` once parsed and passed for the answer (the setup
wrote `{}` as its answer) — nor anything before it (an example in the prose is not the answer); a brace of
the prose that never closes is skipped, as before — a quoted one too (`I escaped the "{" character.`: a
quote alone once passed for an answer cut off, and the complete one after it failed). The setup keeps its
answer (`setup.json`, the library's `samples/setup.json`) only once it made a profile: after it is saved
(it was kept before a refusal — no teacher while the rules decide, an extractor throwing on every sample,
a teacher still failing on them). Each reply is kept beside its
prompt in the work dir (`tuner-reply-*.txt`, `setup-reply.txt`). `TrainDeps.ask` replaces it in tests.
