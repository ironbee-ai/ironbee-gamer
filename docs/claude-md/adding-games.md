# Adding a game, and following its training (the UI)

## The guided flow (src/server/ui/, src/server/ui-server.ts)

**+ Add game** opens a four-step dialog; nothing is saved before the last step.

1. **Page**: the URL is opened and looked at (`POST /api/probe`: `game_open` with the probe adapter
   and the clock running, `game_probe`, a screenshot kept in `<runs>/probes/` and served at
   `/api/probes/<file>.png`; the added game keeps it as `page.png`, its picture until a play leaves
   one). **Next** does it too, with only an address typed: it turns while the page is looked at (and, for a
   page that can only be read by its code, while that is read) and goes on by itself. The verdict names what draws the game and how it will be read, from
   the probe's `suggested` adapter — decided by the LARGEST canvas (a small 2D frame-rate panel
   beside a WebGL game is not a 2D game):
   - a 2D canvas → `canvas2d` (the draw recorder);
   - Phaser → the Phaser dump; PixiJS (the `PIXI` global) → the PixiJS dump; Cocos (`cc.director`) → the Cocos dump;
     Three.js (`THREE`, or the `__THREE__` revision a module or bundled build sets) on a WebGL canvas → the Three.js dump;
   - any other canvas (WebGL from an engine without an adapter, a bundled engine) → `pixels`
     (below).
   Whatever draws it, the page reader (below) starts by itself as soon as the page was looked at: a game's own state is
   the best it can be read by, and until 2026-12-30 a button had to be pressed for it (a motorcycle game was added
   read by its pixels, with nothing said, and rode into the walls). The dump or the pixels are what is left when the code
   could not be read (the trainer not ready, the reading failed or stopped), and the dialog says so, and why, on every step.
   While the code is read its box (the stage, the time, what to do meanwhile) stands on every step. **Add the game** can be
   pressed before it ends: the game is added by itself when the code is read; when it could not be, that is said first and
   the button waits to be pressed again.
2. **Start**: it starts by itself, a key, or a click — picked on the screenshot, stored as
   fractions of the box the game's clicks land on: the largest canvas (saved as `clickTarget`, the
   probe's selector for it, when it is not the first canvas — `game_step` clicks the first by
   default), else the page body. A page with neither (no canvas, a body without a size: what it
   shows is placed out of its flow) takes no start click — no element's box is the picture's. The
   loading time (0–20 s) becomes a `waitMs` before it (validate.ts takes 20 s at most: `game_step`
   waits 30 s, and a real-time play adds the step's advance). The game is saved with the boot the page
   was looked at with (`bootMs: 4000`, `PROBE_BOOT_MS` in page-reader.ts: the probe's picture, and the
   reader's check below), so its start is pressed in play no sooner than the moment it was picked or
   checked at — with the default boot (2.5 s) it was pressed about a second before. A start the page
   reader found is saved as it found it, every step, unless another is chosen here. The key list sits in
   its choice's label, whose control is the radio, and the radios are what is saved: picking a key, or
   opening the list (a click, Space, the arrows, Alt+Down), checks "Press a key" — tabbing past it does
   not, nor Enter on it: Enter there is Next, as in any field, on every platform (the list takes the key
   itself: Chromium submits the form on Enter on a closed list on macOS only, and opens the list elsewhere).
3. **Game**: name, id, how to play (optional: written here, it is kept; left empty, the page reader's `goal` fills it, or
   the first training writes it: "How it is played" below), the score:
   from what the trainer perceives (`fromState`) or a page expression (writing one in its field chooses
   it; chosen, it must be written: an empty one is refused, not saved as `fromState`; written while the
   trainer's reading is chosen, it is refused too — it would be left out); its label; seconds per game
   (whole, 5–600).
4. **Engine**: Laya (the rules as code, then distillation) or Jev, saved as `preferredEngine` — the
   rules (code) are not offered as an engine: Laya learns them and a check holds an engine against them
   (`ibgamer play --engine rules` still plays them). Laya is shown ready, and chosen
   first, by its Python (the status's `engines.laya.python`: a new game needs no checkpoint yet). The
   first training can start at once (with the rules deciding when Laya is chosen; with Jev, only
   while the status says Jev is ready — Jev decides its every move; any training only while the trainer's
   CLI is there. The Train buttons follow the same rules, and the server refuses such a training with a
   400 naming what Jev or the trainer lacks, before anything runs; `ibgamer train` refuses one without the
   trainer's CLI too, by the same check (`trainerHealth`), before Jev is asked or its daemon starts).
   **…for real time** (the wizard's box, later the setup checklist's **Train for real time**, and Train with the
   clock running once the game is played live): a game that does not wait for the player is trained as Laya plays live (docs/claude-md/training.md: the rules 45–90 ms late, simulated,
   every seed at 45, 68 and 90 ms) — no lag to pick; not for Jev (hundreds of ms: the box is off for it, and the
   server refuses it). **Notes for the trainer** (the wizard's and Train's, optional): what the game should be
   played like, told to the trainer in its every prompt (docs/claude-md/training.md).

Each step checks what it holds before Next (Add, on the last): a number out of its field's range says
which field and why, and Next waits. A Next that waits with nothing refused says what for, in a line above
the buttons (`stepCheck`'s `wait`: the page not looked at yet, a start click not picked, a name
or an id missing). The form is not validated by the browser (`novalidate`): a value it
refuses in a step already left stops "Add the game" with nothing said but a line in the console.

What was found is for the address it was looked at with: a new look, another address or the dialog
opened again drops the probe, the reader (a reader still being written is no longer waited for) and
the start picked on the old picture; Next waits for the new look. The reader may answer while a later
step is open: its start and score expression go only where nothing was chosen in this dialog — a start
or a score chosen here, before it answered too, is kept — and a note says what it filled in or left.
While it is being written (minutes) the first step says so as it goes — a spinner, the step it is on and
its time so far — and every later step in a line. Next stays free meanwhile (the other
steps can be filled in), but **Add the game** waits for it: added before it answered, the game was saved
read as it is drawn, with nothing said. **Stop** lets go of it (what it answers is left unread).
The score's page expression is a field of several lines (a score read from the game's own objects is long).
Enter in a field is Next until the last step.

Saving (`POST /api/games`) refuses (409) an id the library has, and one whose user folder a removed
game left behind (profiles, checkpoints, decisions — the new game would take them over): remove it
first (`ibgamer library remove <id>`) or choose another id. A definition the library refuses is a 400
naming the field.

**A game that moves things with CSS** (`animationClock: true` in game.json): its CSS animations and
transitions are held and run on game time with the clock (docs/claude-md/devtools-plugin.md) — without
it they run in real time while the game waits for a decision. Flappy Bird (floppybird's pipes) needs it.

**How it is played** (`configs`, `preferredConfig` in game.json; `src/game/configs.ts`): the engine and
clock pairs the game is offered with (`live: true` = the clock never pauses; `version` when a pair needs a
particular profile, e.g. a plan-mode one for Jev in real time, or a version trained for real time — Laya
then plays that version's own checkpoint; `lagMs` on a live pair: a lag-aware version's inputs land no
sooner than that, the lag it was trained at) and the one the UI opens it with. Written from
measurements — a live pair from games played live for real, not from `play --lag` alone — by hand or by
whoever measured (the built-in games). **A game that lists none** — one added here — is offered what its
versions earn (`playConfigs`; the game detail's `configs` and `live`): every engine with the clock paused,
and live Laya and the rules on the newest version trained for real time whose real-time score (as training
measured it) is at least 80 % of its paused one (`LIVE_SHARE`; for a version kept for real time only, of the
active version's), that version pinned and its inputs held to the lag it was measured at; never Jev live.
A game whose newest version is not the one to train and distil from (one trained for another engine) names
its active version in game.json (`activeVersion`: active until the user, a training or `library activate`
sets one). A live version Laya has not learnt gets **⚡ Distill vN for live** in the checklist. Until one is, the live clock is greyed out saying why, and the
setup checklist offers **Train for real time**. The UI greys out every other engine and clock, and `parsePlayRequest` refuses them
(the CLI does not: it is for trying, though it plays a listed pair's `version` unless `--profile-version`
names another, and its `lagMs`). An engine is judged per clock, as the server takes a play: Laya with its
Python ready and a checkpoint a play can take of the version that clock plays (the pair's `version`, else
the one its checkpoint learnt), the rules with that version's rules as code — Laya not by the status's
`engines.laya.ok`, which is any game's. A clock the engine chosen cannot play with is greyed out too, its
title saying why (no checkpoint, or no rules as code, in the version it pins), and the clock chosen moves
to one it can; an engine is offered while some clock can play, else greyed out with the reasons beside it.
The Engine select keeps the engine WANTED apart from the one it shows: a game opens wanting its own
(`preferredConfig`, else `preferredEngine`, else the engine last wanted there — picked, or wanted by a game
played or trained: Play and Train keep the one wanted, never a fallback shown), a pick in the select
replaces it, and whenever the select is drawn again — a game opened, a run ended, the library changed, the
status read — it shows the wanted engine as soon as that one can play the game (a training wrote the rules
as code, a distillation made its checkpoint). It offers Laya and Jev (`PICKABLE_ENGINES`): the rules, wanted by
a game before (its config, `preferredEngine` or the engine last wanted), are wanted as Laya, which learns them.
Until then, for Play only, the engine wanted gives way to the first engine that can. The option shown picked again sends no change, and macOS's list sends nothing
once it is open: the list used — pressed with the pointer, or a key other than Tab, Escape, Enter (Play on
macOS), a modifier or a Ctrl/Cmd shortcut — picks the engine it shows, even when it is closed again
unchanged (the two are not told apart), as the wizard's key list does. The status is read again when a run
ends, not only every 30 s; Laya's server is started ahead of Play (`POST /api/laya/warm`) only for a clock
it can play. With every engine greyed out, Play is disabled, its title saying why; a play request with an
empty engine (the UI's, when it had none to offer) is refused (400) as none being ready, one naming an
unknown engine with the kinds there are, and one without `engine` plays the server's default
(`IBGAMER_ENGINE`). Train (and the setup checklist) trains for the engine wanted — picked
among the players, else the game's own (its `preferredConfig`'s, else its `preferredEngine`) —, never for a fallback
the select shows, else for the server's default; while the select shows another, Train's title and the checklist name
it. Train acts on the Clock chosen too (docs/claude-md/improve.md). Enter in a field of the play form is Play, but in Train
iterations — Train's field — it is Train (nothing while Train is disabled, as a disabled Play takes no
Enter).

A game's page shows its **setup checklist**: added (how it is read) → trained (version, score) → Laya
taught (when Laya is the engine it is trained for, or it has a checkpoint) → playable → played live (with Laya)
— each open step with its button, a running step with its stage, bar and time left. Playable with Jev or
Laya by the Engine select's own test: some clock offered with it can play (Jev's key; Laya's Python and a
checkpoint of the version that clock plays); else why not, beside it. **Train** checks how the engine
and clock chosen play, fixes what loses (else trains for a higher score) and checks again (docs/claude-md/improve.md);
with nothing to check yet it does what the engine chosen needs (src/train/train-for.ts): Jev's rules in words, the
rules as code, or for Laya the rules as code and then Laya taught the version kept (`LayaTrainingTracker`: the
training's stages, then Laya's) — Laya with no model of the version it plays taught that version alone; Train for
Laya is refused (greyed out, saying why) without Laya's Python, and the server refuses it too. There is no Distill
or Improve button beside it any more. The checklist's
distillation steps are offered only while Laya's Python is ready and, for an active version without its rules
as code (the trainer writes them first), the trainer's CLI is there; else why, beside it. The server
refuses such a distillation before a run begins — a 400 naming what is missing, a 409 while a
distillation in another process holds Laya's port —, and `ibgamer laya distill` before its daemon starts
(Laya's Python first, then the trainer). A distillation stopped is recorded as stopped, as a play or a
training is, not as failed.

An Android game is added from its APK — the wizard's first step takes one beside the URL (its start step is skipped:
Train finds the way in), or `ibgamer device add <apk> --goal "…"`: docs/claude-md/android.md.

## How it is played (src/reader/goal-writer.ts)

`goal` may be empty in game.json (validate.ts): nobody wrote it and no page reader proposed it (a game read by its
pixels, an Android game, `ibgamer device add` without `--goal`). Its first training has the trainer write it, after the
way in and before anything is set up (`readyGame`, src/train/ready.ts): the game is opened as it is played, its start run, the
usual inputs tried one after another (keys and a click; taps and swipes for an app) with a screenshot after each, and
the trainer reads those, the text the page showed and what `collectPageCode` could get of its code. Two or three
sentences, 600 characters at most (`goalOf`, the page reader's rule), saved as the game's `goal`. A failure is said in
the log and the training goes on; the next training asks again. The way in's prompts say when no goal is known yet.

## The way in (src/reader/start-finder.ts)

A game the person adds may open on a title, a "New game", an episode and a skill to pick, a name to type, a loading screen
— and the start the wizard takes (by itself, one key, one click) stops on the first of them: every game of a training is
then played on a menu, and the version learns the menu (2026-10-09: a shooter's first profile was set up on its
episode choice). So **Train finds the way in first** for a game of the user library alone (`sourceOf` USER; a built-in game's
start was set up and measured there) whose `startFound` is not set (`readyGame`, src/train/ready.ts, before the check), and
`ibgamer start <game>` does it by hand:

- the game is opened as it is played (its perception, its custom script, the clock frozen, its boot; a training seed) and
  its own `start` run — a start that reaches play is kept as it is;
- a step at a time, the trainer is shown a screenshot (Read in its work directory), the page's visible text, the elements a
  click can aim at (buttons, links, fields, a canvas — each with a selector that finds it again), the click target's box,
  what has the focus and the game's own reading (its perception read, inside the look's page expression), and replies
  `{screen, playing, step}`: one input — keys, a click on the game, a `clickOn` a listed element, `type` text, a wait — and
  its game time (a second when it names none). A step is checked as a start's step is; a reply that is no step is asked
  again once, a step the page refuses (`clickOn` nothing shown) is told back and not kept; 16 new steps at most;
- said to be played, the whole start is run again on a fresh load of an unseen seed, back to back as a start runs (no
  trainer between the steps: a loading screen it waited out while thinking may not be done), and the trainer looks at that
  screen too. Play there: the steps are the game's `start`, saved with `startFound: true`. Not: it goes on from where that
  load stands, then checks the next seed (two at most), else the run fails saying so — a start to set by hand.

Where a game offers several modes, the person's words decide (`MODE_RULE`, said to the page reader too): a mode they name is
taken, online against real people included; when they name none, the one against the computer (practice, bots) where there is
one. A start that already leads to another mode than the one asked for is not play: the trainer names the step out of it, or
says `restart` (once), and the way in is looked for from the first screen, the start's loading waits kept.

A mode that is a match on a server (other people in it, or a clock that runs on without the page) cannot be frozen: the
trainer says `online` on the step that enters it, and the game is opened again with its clock running before that step is
taken. The start is then saved with `online: true`, and the game is played so everywhere (`openRequest`): never frozen, never
seeded (a seeded page comes back as the same guest), one game at a time, `Pace.REALTIME` whatever was asked.

A version set up from the screens the old start stopped on stays in the library; the log says so.

An Android game is looked at through Android's own views instead of a page (`android.look`: their text, and where a tap
lands on each, as fractions of the screen) and its trainer is asked for taps, `Back` and waits (`appStepPrompt`):
docs/claude-md/android.md, "Finding the way in".

## The page reader (src/reader/page-reader.ts)

For a game no adapter reads, and often sharper than a dump for one that is: the trainer writes
ONE page expression returning the game's own state. `PageReaderWriter.write({ url, workDir,
viewport? })` — in the UI by itself once the page was looked at, "Try again" after a failure (`POST /api/reader`, polled at
`GET /api/reader/:id`, on a daemon of its own):

- **look**: probe + screenshot, the clock running;
- **collect**: the page's scripts (tags and loaded resources; of more than 80 the last 80, a game's own come after its
  libraries, and the earlier ones are named in `page.json`) into
  `scripts/NN-name.js`, long lines broken (Read pages by lines); an engine by its file name (`pixi.min.js`) over
  600,000 characters is named in `page.json`, not copied. Any other build over that is a bundle with its engine in it: the
  parts of it that are the game's (`src/reader/bundle.ts`: cut into 40,000-character parts, one Read each, those kept whose
  words are a game's (of any kind: score, lives, turns, cards, tiles, bullets, key names, page calls) rather than a renderer's,
  the first and the last always, where bundlers put the entry module, 600,000 characters at most;
  nothing is run or parsed) go into `scripts/NN-name.part-MM.js`, listed in the prompt with the words each uses. A
  download stops at 12 MB. Inline scripts go into `inline-N.js`, and the globals the page's own code added. `page.json` also shows, with the code
  around each, the globals the scripts set by name (`globalsSet`) and the options they read from the page's address
  (`addressOptions`). Scripts of the page's (or its game frame's) own origin come as the
  page fetched them (the probe's `sources`); the others are downloaded by this
  process, whatever the page lists: from the page's own origin (the address the game was added with:
  a game served on this machine reads its own scripts), else only from a public address — `localhost`
  names and loopback, private, shared, link-local (the cloud metadata services), unique-local and
  unspecified addresses are refused, IPv4 and IPv6, IPv4-mapped and inside NAT64 / 6to4 too
  (`scriptRefusal`, `isPublicAddress`). A name is checked when it is connected to (`publicOnlyLookup`:
  the address checked is the one connected to), and a redirect is followed by hand, each hop checked;
  what was left out is named in `page.json`;
- **the address**: a game that keeps its state in a module may open it with an option of its own (`?debug` sets a
  global); when `addressOptions` has any, the trainer may name some in `query` (only options the code reads, none
  that changes the game's rules), the reader is checked at that address and the proposal's `url` is it (the wizard adds
  the game with it);
- **the trainer** (reading its work dir) replies `{ read, format, score?, start?, goal?, query?, notes? }` — `goal`: how the
  game is played, as its player would be told (the controls, the aim, what ends a game; no strategy), from the page's
  own words (`page.json`'s `text`, the first lines the page shows) and its code, 600 characters at most;
- **check**, as the added game will be played: the clock frozen (on a Phaser page with the Phaser
  adapter, whose `window.__ibgamer.phaser.game()` hands over the running game), the boot it is saved
  with (`PROBE_BOOT_MS`; in play the wizard's loading step follows it, so the start comes no sooner
  there), the proposed start sent as the player sends a start (`inputSteps`: a
  `holdFrom` step's keys let go by the next step, or after the last) — its clicks on what the added
  game's will land on, by the wizard's rule (`clickTargetFor`, the twin of `targetOf` in ui/src/lib/new-game.ts:
  the largest canvas, else the body) —, then 6 steps
  of 500 ms — each reading a plain JSON object, no throw, under 20,000 characters, and each score
  reading `{ over: <boolean>, score: <number> }` (a bare number or null reads 0, never over); one
  repair round with what failed.
- **another page**: a menu may be a page of its own whose button opens the game's (`samePage`: the address the page was at once loaded, without its
  options and anchor). When the start leads there, that page's code is collected too (`game-page/`), and the trainer writes the
  reader again with both, before the check.

Its `goal` is put into the wizard's **How to play** when nothing is written there (written before it answered, the
field is kept and the note says so); the field says who wrote what is in it, and that it can be changed: it is what
the trainer and the engine are told the game is.

The proposal becomes `perception: { adapter, read, format }` — `phaser` on a Phaser page (its
game-instance helper stays installed), `three` on a Three.js page (its scene helpers stay installed), else
`custom` — and, when given, the score expression and the start. On a Three.js page the look installs the
Three.js adapter with the probe and keeps its dump as `three-scene.json` for the trainer, whose prompt names
the helpers: `window.__ibgamer.three.scene()`, `.camera()`, `.renderer()`, `.dump()` — the game's objects
(their names, `userData`) where its code keeps them in a module and sets no global.

## WebGL without a reader: the PixiJS adapter (src/devtools-plugin/page/pixi.ts)

v4–v8, installed before the page's scripts: an accessor catches `window.PIXI` when the build
assigns it, `render` is wrapped on the renderer classes to keep the root each frame draws, and the
dump lists what is drawn: `{ type, tex?, x, y, w?, h?, a?, fill?, tint?, alpha?, text?, name? }`
(graphics by their bounds and fill colour — what tells a brick from the paddle). Before a first
render (a menu waiting for a key) the root is the biggest parentless Container a page global holds.
It needs the `PIXI` global: a bundled PixiJS is read by the page reader.

## Anything a canvas shows: pixel perception (src/devtools-plugin/page/pixels.ts)

`perception: { adapter: "pixels", grid?: { width, height? } }` (8–160 cells across, default 64; down
by the canvas's aspect unless given): each read copies the page's largest canvas at its own size and
averages it down on the CPU (each cell the whole-number mean of the pixels it covers; the browser's
smoothed scaling, used before, depends on the GPU) into `{ w, h, box, px }` — `px` row-major, 3 hex digits a cell (4 bits a channel,
`"f80"`), `box` the canvas on the page; null without a canvas or when the page may not read it back
(a cross-origin image drawn without CORS). WebGL contexts are made with `preserveDrawingBuffer:
true` (merged into the page's attributes), or a read between two steps — the clock frozen — would
find the buffer already cleared. It knows no objects: the trainer's extractor finds them by colour,
from the screenshots and the setup summary (grid size and the most frequent colours). Less exact
than a dump or a reader. Checked live on a Cocos 3D (WebGL) demo: a 48×32 grid of 79 colours, the lit
island where the screenshot has it, not a cleared buffer. Trained on Flappy Bird read by its pixels
only (a user-library copy, `flappy-pixels`, retired on 2026-09-29 with the Phaser Flappy): the trainer wrote the extractor from the colour grid,
v1 → v3 went 7 → 27.7 walls, and Laya learnt v3 exactly (34, 34, 8 on the profile's seeds, the same
as its rules; 26 ms) — against 34 ×3 for the same game read through Phaser. Measured with `ibgamer
check` (2026-09-29): one play after the other, every frame is the same; two WebGL pages playing at
once differ from the first frame by a quantisation step in a cell or so (`raw.px[5050]: …767654… ≠
…767554…`), the CPU averaging kept — the pages render a frame a hair apart, and the plays still end
the same (14 and 14); a 2D-canvas game (Pac-Man) is the same both ways. Earlier the trainer's parallel
evaluation gave v3 15, 34, 34 and the distiller's sequential one 34, 34, 8, which such a step can
explain when a colour threshold sits on it.

## The Cocos adapter (src/devtools-plugin/page/cocos.ts)

Cocos Creator 2.x / 3.x and cocos2d-js: when a dump is asked for, the scene `cc.director` runs is
walked (inactive, invisible and fully transparent nodes skipped) and every node that draws — a
Sprite, Label or Graphics component; in cocos2d-js the node itself — is listed: `{ type, name?,
tex?, x, y, w?, h?, a?, tint?, alpha?, text? }`. Cocos puts the origin at the bottom left with y up;
the dump turns it to the top left, y down, in the game's design pixels (`cc.view`'s visible size),
and `a` to degrees clockwise, so it reads like the other dumps. Positions come from the engine
(3.x `worldPosition` / `worldScale` and the UITransform's size; 2.x and cocos2d-js
`convertToWorldSpaceAR`, scales multiplied down the tree). A 3D scene's nodes are world units, not
screen pixels, and 3D meshes are not listed at all (pixel perception reads a 3D scene). Checked
live on Creator 1.9, 2.0 and 3.4 builds: a background, a tinted dialog box and its label's text; on
3.4 (a 1920×1280 design shown at 960×640) a title, two buttons and three sprites exactly where the
screenshot has them at that scale.

## The Three.js adapter (src/devtools-plugin/page/three.ts)

Any Three.js build, a module or bundled one too (no `THREE` global): installed before the page's scripts, it puts
an event target at `window.__THREE_DEVTOOLS__` (one the Three.js browser extension put there is listened to as it
is), where Three.js announces every `Scene` and `WebGLRenderer` it makes (`observe`) and its revision (`register`).
Each renderer's own `render` (set on the instance) is wrapped to note the scene it draws, the camera, and whether it
went to the screen (no render target). The dump is of the main scene — the largest one the largest canvas's
renderer drew of late (its last 8 scenes: a minimap's, a post-processing quad's are smaller), through the camera it
drew it to the screen with, else the last (a composer draws the world into a target) —: `{ version, camera: { type,
x, y, z, yaw, pitch, fov? } | null, canvas: { w, h }, total, objects: [{ type, name?, group?, geo?, x, y, z, r?, yaw?,
d?, sx?, sy?, off?, col?, tex?, n?, parts? }], hud: [{ t, x, y, id? }] }`. Objects are what is drawn (Mesh, Sprite,
Points, Line; visible, on the camera's layers), at most 20,000 nodes looked at and the 120 nearest the camera listed:
world position (y up), `r` the bounding radius, `yaw` the object's +z in degrees about y (0 along +z, 90 along +x;
the camera's, where it looks, likewise), `d` the distance to the camera, `sx`, `sy` where it shows on the canvas (CSS
pixels; `off` outside the picture or behind the camera), `group` the nearest named ancestor, the material's colour
and texture, an instanced mesh's count. Pieces drawn at the very same place (one model's meshes: a car's body and
its lights, a tyre and its rim) are one entry, `parts` how many. `hud` is the page's own short texts over the game
(a 3D game draws its speedometer and menus as page elements), placed as `sx`, `sy`. Before a frame is drawn, the
largest scene announced (or a page global holds), world positions only. `scene()`, `camera()`, `renderer()` hand them
to a reader written for one game.

Checked live (2026-10-06) on a driving game (Three.js r168 bundled, a 1 MB module): on the menu its
car preview (`BODY_H`, `wheel_FL`…) and the menu's texts; in a race, on the frozen clock, the city (~2,550 drawn
meshes), the player's car right in front of the camera (`BODY_H`, `vpbulletgreen_sd.png`), traffic and a police car
(`vpcop_ca_sdlft.png`), pedestrians (`SkinnedMesh`) and the speedometer (`speed-number`): ArrowUp took it to 45 and
56, ArrowLeft turned the camera's yaw 0 → 35.

## Run progress (src/run/progress.ts)

`ProgressTracker(kind, { iterations?, rounds?, setup? })` reads a run's phases and log lines —
the trainer and the distiller know nothing of it — into `RunProgress { stages: [{ label, state:
done | current | todo | skipped, detail? }], fraction?, overall, eta?, results }`, kept on the
`RunRecord` and broadcast as `{ type: "progress", id, progress }`. The server adds when the current step began
(`enterProgress`: `progress.stepAt`; `enterPhase`: `record.phaseAt`), kept while a step only counts on (1 of 3 games, 2 of 3).

The pages say that a run is alive with it (ui/src/parts/working.tsx: `Since`, `stepOf`, `Loading`): a turning ring at the
current step, how long it has been at it, a light along the bar, and, when no picture has come for 2.5 s (the trainer
writes, numbers are tried), the last one darkened under what is being done. A pressed button (`busy`) turns until its
answer is there. With reduced motion nothing turns: the time goes on.

- distill: the teacher plays → Laya learns → per DAgger round: Laya plays, the teacher corrects →
  Laya learns from it → Laya plays the test games. The time left is `finetune.py`'s own `ETA`.
- train: [setup] → measuring → iteration i/N; the time left from the finished iterations' average.

A log line reworded in the distiller or `finetune.py` loses its stage detail: the tests pin them.
