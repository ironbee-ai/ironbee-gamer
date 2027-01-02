# Project structure

```
src/
  cli/main.ts               ibgamer: ui | play | train (--check-only, --no-check) | test | start | probe | measure | check | library (list/show/activate/import/export/remove/games) | laya (setup/distill/eval/list/serve) | device (setup/start/stop/status/add)
  config/config.ts          env → GamerConfig (engine, daemon, UI 1986, ~/.ibgamer, the trainer: env, else <home>/settings.json); loadDotEnv
  engine/                   DecisionEngine interface; systemone.ts (the /v1/systemone client, retries), jev.ts, laya.ts
  net/http.ts               undici HTTP/2 keep-alive pool for the engine
  devtools/
    protocol.ts             the game tools' wire shapes, shared with the plugin (Adapter, OpenRequest, StepRequest, …)
    client.ts               DevtoolsClient (POST /call, one session per run) — the GameBrowser the player uses
    daemon.ts               ensureDaemon: reuse or start a DevTools daemon with TOOL_PLUGINS=game-tools.mjs
  device/                   Android games on an emulator this process drives (docs/claude-md/android.md)
    sdk.ts, avd.ts          the Android SDK found; the game AVD (ibgamer-game) made from a system image it has
    emulator.ts             boot (gRPC behind a token), discovery files, EmulatorControl (frames, touches, keys over gRPC)
    adb.ts                  install, a fresh start, the process id, uiautomator dump, system keys
    frida.ts, clock-agent.ts  frida-server on the device; the frozen clock (a spawned game held from its first frame; one thread's for Unity); the Unity reader's attach
    agents/unity.js         the Unity reader (frida-il2cpp-bridge), bundled by the build into dist/device/agents/unity.js
    video.ts                ScreenRecording: the emulator's screenrecord into .webm parts, joined by ffmpeg
    ocr.ts                  ScreenText: the screen's text and where each line is (macOS Vision, a Swift helper compiled into <home>/bin), for a score read off the screen
    android-game.ts         AndroidGame: the GameBrowser of an app (open/step/screenshot/live frames)
    host.ts                 DeviceHost: the emulators, one game at a time each
    router.ts               GameRouter: android-app:// to the device, any other address to the DevTools browser
    grid.ts, png.ts, ui-tree.ts, apk.ts  the screen as the pixel grid; PNG frames; the views' look; an APK's badging
  devtools-plugin/          the game tools, bundled into dist/devtools-plugin/game-tools.mjs (see devtools-plugin.md)
    page/                   page-side adapters: canvas2d recorder, Phaser dump, PixiJS dump, Cocos dump, Three.js scene dump, pixel grid, probe, seed, animation clock, input counter, timer nudge, quick turns, clock log replay, boot work counter (decodes, WebAssembly, IndexedDB), session-storage clear
    game-frame.ts           gameFrame: the document the game runs in (the page, or the frame that fills it)
    time.ts                 runGameTime: the frozen clock's game time, the CSS animations following it (animation clock)
  game/
    types.ts                GameDefinition (reach/start/measure), Profile (extractor, rules, actions, timing, tests), FailureWindow
    validate.ts             validateGame / validateProfile / validateRegressionTest: field-named errors
    open.ts                 a game → game_open request; rawFormat (for prompts); perceivedKinds (novelty keys)
    configs.ts              playConfigs (a game's configs, else those its versions earn) / offeredConfig / describeConfig; LIVE_LATENCY, liveFloorMs, liveReadiness
  library/store.ts          Library: built-in + user roots, versions, active, windows, files, import/export
  hf-library/               the Hugging Face library: export (what plays a game, paths scrubbed), push (hf upload), client (HTTPS + sha256), pull (into the library)
  reader/page-reader.ts     PageReaderWriter: the trainer writes a page expression for the game's own state, checked on the page
  reader/bundle.ts          what a page's scripts say without running them: the game's own part of a big build, the globals set, the options of the address
  train/ready.ts            readyGame: before any training, the way in found and how it is played written, saved with the game
  reader/goal-writer.ts     GoalWriter: how a game is played, written by the trainer at a first training when it was left empty
  reader/start-finder.ts    StartFinder: the trainer finds the way into a game's play (title, menus, a name, loading), checked on a fresh load
  reader/score-reader.ts    ScoreReaderWriter: the trainer writes an Android game's score expression from its screen's text (ocr), checked on the screens read
  play/
    player.ts               Player: episodes, the step loop, fruitless marking, askWhen, pace, evidence, decide(); plan mode's loop
    plan.ts                 plan mode: slot questions, the PLAN instructions, planInputs (one change per plan)
    film.ts                 a play's recording put back on the game's clock (an .mp4 in its place; ffmpeg)
    rounds.ts               a game waiting between rounds taken on (keys let go, its resume, 3 in a row at most); inputSteps (a start or resume sequence, a holdFrom step's keys let go by the next) — shared with run/check.ts
    look.ts                 lookOf: an action's turn of the mouse, by a number or a state field
    guard.ts                guardState (advice stripping), stateSignature
    setbacks.ts             what goes wrong while the game goes on (`setbackWhen`), watched for training
    sandbox.ts              Extractor / Predicate / Teacher in isolated V8 contexts
  train/
    trainer.ts              Trainer: setup (new game) + tuning iterations + windows + acceptance
    train-for.ts            trainFor: a training for the engine chosen — Jev, the rules, or for Laya the rules then a distillation (layaToTeach: Laya alone when it has no model of its version)
    prompts.ts              setup and tune prompts
    practice.ts             the numbers in the rules tried in a simulation written from the game's code: makeGround (checked against real games), searchKnobs
    practice-worker.ts      a worker thread that plays it
    knobs.ts                the numbers a version's rules name (KNOBS), read and written in the source
    regression.ts           offline regression tests over saved windows
    teacher-writer.ts       TeacherWriter: the trainer writes teach(state); checked (agreement, own play); saved as a version
    claude.ts               the trainer as the Claude Code CLI (childEnv, Read rule, JSON reply parsing)
    codex.ts                the trainer as the Codex CLI (codex exec, read-only sandbox; the models it lists)
    trainer-cli.ts          which CLI the trainer is and its model: askTrainer, trainerHealth, the settings file, the environment
  distill/
    distiller.ts            Distiller: teacher games → finetune → DAgger rounds → the student on the seeds
    teacher.ts              RulesTeacher: teach(state) standing where an engine stands (exploration, onLabel)
    laya-runtime.ts         the Python with Laya, checkpoints per game, serve.py / finetune.py processes
    laya-play.ts            LayaServers: one local server for the games played with Laya (UI, CLI)
  improve/                  Train with something to check (docs/claude-md/improve.md)
    check.ts                checkPlay: an engine on a clock beside its rules — the seeds each plays below its reference, the verdict, the divergences
    improve.ts              Improver: check → the fix (Laya taught more, Jev's instructions or the rules trained; nothing losing: trained for a higher score) → check again → configs pinned, or undone; nothingToCheck: why a training starts there instead
  edge/                     Test: a game's edge cases (docs/claude-md/edge-cases.md)
    edge-tester.ts          EdgeTester: the normal play → the plan → each case tried → those that missed again → each fault a second time
    prompts.ts              what the trainer is asked as the tester, and its replies read (planOf, repairOf, judgementOf, againOf)
    drive.ts                a case's script: `drive(input, memory, info)` in the sandbox, a player's inputs only
    report.ts, types.ts     edge-report.md / .json; EdgeCase, EdgeTry, EdgeFinding, EdgeReport
  run/
    play.ts                 playGame (the custom perception script from the library)
    check.ts                checkReplay / firstDifference: a seed played twice, the first frame that differs (ibgamer check)
    measure.ts              measureVersion: a version measured again as training records it (ibgamer measure)
    runs.ts                 RunRecord / RunStore (~/.ibgamer/runs/<id>/run.json + video + screenshots)
    progress.ts             ProgressTracker: a train / distill run's stages, bar, time left and results, from its phases and log lines
    decision-log.ts         DecisionLog: the engine's decisions as distillation rows (strict for a distillation's own rows)
  util/
    rows.ts                 forEachJsonRow (a rows file streamed, torn lines skipped and reported), appendRow (a failed append truncated back)
    time.ts                 sleep
  server/
    ui-server.ts            the web UI's API, runs, the live-view hub, the daemon it owns
    live-hub.ts             relays DevTools' screencast frames to viewers (never their input), and an Android game's (publish)
    http-guards.ts          Host/Origin guards, files served (serveFile: 404 when unreadable), video ranges
ui/                         the web UI: React 19, Tailwind 4, shadcn's parts over Base UI, built by Vite into dist/server/ui (flat: the server takes plain file names)
  src/index.css             its look in one place: the colours (bright green, #00ff8b, for what acts; red, orange, a deep green for how a game stands), 4px corners
  src/lib/                  api (the server's answers), store (one store outside React: a reading redraws only what shows it), play (who can play what, and why not), new-game (the wizard's definition), route, format
  src/parts/                shell, search, screen (the live view), report (a test's cases, their videos), run-view, versions, run-dialogs, add-game, hugging-face, working (what says that something goes on)
  src/pages/                home, library, game, activity, settings
laya/
  finetune.py               distil a game's decisions into a Laya checkpoint (MPS/CUDA/CPU)
  serve.py                  serve checkpoints by name over /v1/systemone
library/                    the built-in games (dino — with its research history —, flappy-bird (floppybird), pacman-ghosts, doodle-jump, pop-the-lock, super-coin-box, tetris, snake, racer, mario, breakout — added through the UI's wizard)
research/                   the research prototype and KNOW-HOW.md, kept as they were
tests/                      unit/<area>, integration/ (live daemon, IBGAMER_E2E=1), helpers/, fixtures/runner.html, fixtures/android/hopper (the Android test game: node scripts/build-test-apk.js)
```
