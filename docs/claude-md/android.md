# Android games (src/device/)

An Android game is a library game whose address is `android-app://<package>` (Android's own URI scheme). It is played
on an emulator this process drives, through the same `GameBrowser` a browser game is played through (`AndroidGame`): play,
training, measuring, checking, distilling and finding the way in all work on it unchanged. `GameRouter` (router.ts) is
what every `openBrowser()` hands out (the CLI's `gameBrowser`, the UI server's): an `android-app://` open goes to the
device, any other to the DevTools browser, and every later call goes where the session was opened.

## The game

```json
{ "id": "hopper", "name": "Hopper", "url": "android-app://ai.ironbee.hopper",
  "android": { "apk": "hopper.apk", "activity": ".MainActivity" },
  "perception": { "adapter": "pixels", "grid": { "width": 48 } },
  "score": { "fromState": true, "label": "blocks passed" }, … }
```

- `android.apk`: a file in the game's folder, installed when the emulator lacks the app (`install -r -g`; an app already
  installed is not updated from it). `android.activity`: `.Main` or the full class name; default the launcher's.
- Read by its screen — `perception.adapter: pixels`, pixel perception's colour grid (grid.ts: the page's arithmetic cell
  for cell, `{ w, h, box, px }`, `box` the display), so a pixels extractor reads an app alike — or, a Unity game built
  with IL2CPP, by its own objects (`unity`: "The Unity reader" below).
- Its score: an expression over the raw input (`score.expression`: `raw`, a `memory` lasting the game and `ocr` — Evaluator,
  src/play/sandbox.ts, a sandboxed script as the others), read on this side; else from the state (`fromState`). Prefer
  the expression: a score the extractor counts is the tuner's to get wrong — Stack Tower 3D's first version counted a
  landing at every change of a block's colour and measured 76.7 (random play 629), and training then turned away the
  versions that counted right (24.7, 1.0) as worse. **Read off the screen** (`score.ocr: true`, an expression only): the
  screen's text, macOS's Vision (src/device/ocr.ts: a Swift program compiled on first use into `<home>/bin`, kept running,
  ~110–150 ms a 720×1280 screen), handed to the expression as `ocr` — `[{ text, confidence, x, y, w, h }]`, fractions from
  the top left, the whole screen read (a digit cut out alone was missed) —, read every 500 ms of game time (the last
  reading meanwhile; a step asks for one with `ocr: true`). Written by the trainer once (`ScoreReaderWriter`,
  src/reader/score-reader.ts): the game played blind for 40 readings with a screenshot every 8, the expression run over
  them in order (its memory carried), kept only when it throws on none and reads a number on half of them at least (one
  repair round). A training of an Android game with no score expression writes it first and saves it in game.json;
  `ibgamer device score <game>` writes it by hand. Stack Tower: "the centred number at the top", GAME OVER its end —
  its rules measured 6, 3, 3 where the extractor's count had said 76.7. Refused: `clickTarget`, `pageStyle`, `animationClock`, `viewport`, and
  steps' `clickOn` / `holdFrom` / `typeFrom` (validate.ts, and AndroidGame again).
- Input: a click is a tap at fractions of the screen (finger 1), held a few frames — live 50 ms of real time, with the
  clock held 50 ms of game time, then lifted and the rest of the step run (pressed and released in one frame was no tap
  to Unity's Input System: Piggy Bash never started; lifted only at the step's end, a menu button, which acts on its
  release, showed its next screen in the next step, and BlastOff's Play was tapped before it was there) —, a pointer a
  finger held (finger 0) — a list of points holds that many (fingers 0, 2–5, five at most: a pinch, two thumbs) —, a swipe
  (`swipe: { from, to, ms? }`, an action's or a start step's; a list of them at once) a finger (6 on) moved from one point to
  the other in 16 ms frames over `ms` (150 by default) of game time and lifted — in the browser the first path is a mouse
  drag —, keys
  the emulator's keys by their DOM names; `Back`, `Home`, `Menu`, `AppSwitch` are Android's own (`input keyevent`).
- No seeds (an app's random is its own): two games of a seed differ, as live games do.
- `ibgamer device add <apk> --goal "<how it is played>" [--id --name --score-label --seconds]` adds one: aapt2's badging
  gives the package, the launcher activity, the name and the native code's ABIs (a warning when the host's is not
  among them: a recent arm64 image runs no 32-bit code); the APK is copied in as `<id>.apk`.

## The emulator

- `ibgamer device setup` makes the game AVD `ibgamer-game` (avd.ts; the SDK's avdmanager is often missing): 720×1280,
  1.5 GB, cold boot, from the SDK's image of the host's ABI — a Google APIs one without the Play Store first (adb runs
  as root there; Frida needs it), the newest API.
- `ibgamer device start` boots it (emulator.ts: `-grpc <free port> -grpc-use-token -no-snapshot -no-boot-anim -no-audio`,
  its own process group, outliving the command) and waits for Android's boot (22 s cold, measured); `stop`, `status`.
  With `-grpc-use-token` the gRPC service listens on 127.0.0.1 only and asks for the token its discovery file
  (`pid_<pid>.ini`) holds; without it, it listens on every interface with no auth.
- A game's agents let go after its app is stopped, not before: detached first, a hook was taken out under a thread in it
  (Hopper's RenderThread died of a SIGSEGV as a game closed).
- `DeviceHost` (host.ts): one emulator by default (`IBGAMER_ANDROID_DEVICES`), one game at a time each — a training's
  parallel games wait their turn, and so does a game of another process (the UI and a terminal's training): a game holds
  the emulator's lock file (`<tmp>/ibgamer-device-<serial>.lock`, its process id; a dead process's is taken over), and
  another looks again every 500 ms — in turn: a waiting process leaves `<lock>.want-<pid>` (the time it began to wait),
  and the emulator goes to the one that waited longest, so a training's next game does not take it back at once from a
  play waiting in another process (`anotherWaitsFirst`). Before it, a test run beside a training restarted the app under the training's game. A running `ibgamer-game` with a token is used as it is; else one is booted. The CLI
  leaves the one it booted running for the next command; the UI shuts its own down when it stops.
- The SDK: `ANDROID_HOME` / `ANDROID_SDK_ROOT`, else Android Studio's place (sdk.ts).

Measured 2026-10-21 (M4 Max, emulator 36.4.9): a frame over gRPC at 360×640 RGB 3.2 ms (540×1170 6 ms, full-size PNG
150 ms), a touch 1.1 ms; adb's `screencap` ~210 ms and `input tap` ~28 ms (and no finger held) — DevTools' Android tools
go through adb, and boot an emulator with neither gRPC nor snapshots: this process drives it. Snapshots were tried as
seeds and dropped: on a 2 GB AVD a save took 159 s and 1.2 GB, a load 5–15 s, and the app was gone after most loads.

## The frozen clock

A paused VM catches its clocks up when it goes on (+5084 ms of guest MONOTONIC after a 5 s pause), and a process stopped
between steps reads the time it was stopped (Hopper: 8 s of 50 ms steps played 15.6–18.3 s of game; it lets a frame take
250 ms, Unity ⅓ s). So the game's own clocks are moved instead: clock-agent.ts is a Frida agent in the game's process —
`clock_gettime` replaced in C (a CModule; Java's System.nanoTime and SystemClock, a native engine's timer all come
through it) and the vsync's timestamp rewritten in both `dispatchVsync`s (Java's Choreographer through
libandroid_runtime, the NDK's AChoreographer through libgui). The game's monotonic time is `min(real − offset, limit)`,
every other clock moved back by as much: `hold()` sets the limit to now, `advance(ms)` lets it run `ms` on at the game's
own pace. Measured on Hopper: held 2 s, 0 ms of game; `advance(500)`, 496; 40 × 50 ms, exactly 2000.

ART's own time reads keep the real clock: `clock_gettime` is hooked around (onEnter/onLeave, C), and a call whose return
address is in libart.so is left as it is — held, ART's GC suspend barrier, which checks that time passed while it waited,
aborted the app ("Check failed: NanoTime() - start_time >= …", SIGABRT), seven games into a distillation. Java's
System.nanoTime and SystemClock are still held (measured: +0 held 2 s, +500 for 10 × 50 ms). The agent reads the real
clock itself through `syscall(__NR_clock_gettime)`, past the hook.

A finger's moves are handed over whole: Android gives a frame only the batched moves up to its time, and with the frame's
time virtual (behind the real time the moves carry) they waited for good — "Waited 5001ms for MotionEvent", BlastOff
stopped as not responding in its first trained game. `NativeInputEventReceiver::consumeEvents`' frame time is made -1
(consume every batch, no resampling) while the clock is virtual. Replayed, its v1 played 3 games of 30 s with none.

Both hooks are C, run on the game's own threads without the agent's JavaScript: the vsync hook was first a JavaScript
`onEnter`, and the main thread waited for the agent's lock in it (its stack: `dispatchVsync` → Frida's trampoline → a
wait) — Android then called the app frozen ("Input dispatching timed out … Waited 5003ms for FocusEvent").

- frida.ts: `frida-server` of the `frida` module's version on the device (the one DevTools caches in
  `~/.cache/ironbee-devtools`, else downloaded from Frida's releases and unpacked with `xz`), started as root.
- `open` (paused): the app reset (`am force-stop`, `pm clear`, the system dialogs closed), then started by Frida itself
  (`spawnWithClock`: spawned suspended, the agent loaded and holding the time, let go) — its first frame sees the time it
  started at (started by the launcher and caught after, Hopper ran ~2.5 s first and met its first block at once) —; its
  first frame waited for as `am start -W` does (Android's "Displayed <package>" log: before it the screen is the starting
  window, which Hopper read as its game-over text); then `bootMs` of game time. A step's input is sent with the clock held; `advanceMs` runs, then one frame more (24 ms) for the
  game to draw that moment. 160 steps of 50 ms took 15.7 s of real time.
- Live (`freezeClock: false`): no agent; the game runs on, its time the wall clock since its start.
- No root (a Play Store image): paused play is refused, saying so; live play works.
- Android's error dialogs are off on a game's emulator (`settings put global hide_error_dialogs 1`, when a host takes it),
  and every fresh start closes the system dialogs first: an "isn't responding" dialog left from one game stayed on top of
  every later one and took its focus (the next games read a black screen and the dialog's views).

## The Unity reader

A Unity game built with IL2CPP (its APK carries `lib/<abi>/libil2cpp.so`: `device add` and the wizard see it and choose
`unity`) is read by its own objects: agents/unity.js, bundled with frida-il2cpp-bridge by the build into
`dist/device/agents/unity.js`. A reading is every live instance of the game's own MonoBehaviour scripts (Assembly-CSharp),
found as Unity finds them (`UnityEngine.Object.FindObjectsByType`, whichever of its forms the build kept — Unity strips
what the game does not call; the IL2CPP heap walk from its statics, frida-il2cpp-bridge's `gc.choose`, reached none of
them: Unity's native side holds a component) on Unity's main thread: `{ objects: [{ class, name, active, pos, fields }] }`,
the fields that hold plain values (numbers, booleans, short strings, enums, Vector2/3). A block that fails on the main
thread hands its error back (thrown there, the scheduled call never ended).

Piggy Bash (Unity 6, IL2CPP, arm64; Apache-2.0, github.com/darren-stokes/unity_gamedev_android_tutorial) reads in ~110 ms:
`GameManager { score, gameStarted, spawnRate, maxX }`, `Player { moveSpeed }` and where it is, each falling `Block`. Its
score expression keeps the best `GameManager.score` and calls the game over when `gameStarted` turns false again (a hit
reloads the scene).

Its clock: Unity's main loop (UnityMain) waits each frame on its frame pacer, which waits for time to pass — every thread
held, the main thread waited for good; `Time.timeScale` (Unity's own pause) was stripped from the build, its native call
too. So only UnityMain's clock is virtual (`onlyThread`, a thread id in the C hook), while the vsync's time is virtual on
every thread (Unity takes its frames' time from it: virtual on UnityMain alone, the game ran on while held) and so are the
input events' times Unity's GameActivity glue hands on (`UnityMotionEventCallbacks` / `UnityKeyEventCallbacks`
`…TimeMillisImpl` in libgame.so: its Input System takes no event past its own time, and held, every touch was in its
future). Measured: held 2 s, nothing moved; a held finger moved the pig, and blocks fell only as its time ran. A Unity
game is started by the launcher and booted in real time (its runtime must be up for the reader), then held.

## Finding the way in

StartFinder (docs/claude-md/adding-games.md, "The way in") on an Android game opens it with `android.look`: a reading is
then what Android's own views show (ui-tree.ts, from `uiautomator dump` into a file — to /dev/tty it writes nothing on
recent Androids): their text, and each view a tap can aim at with where it is as fractions of the screen; what the game
draws itself is in the screenshot only. The trainer's prompt (`appStepPrompt`) speaks of a phone: taps at fractions,
`Back` for a dialog or an ad, permission and sign-in screens. Checked live: Hopper's MenuActivity (a native "Welcome"
dialog, then "TAP TO START" drawn on the canvas) — the trainer tapped PLAY at the view's place, tapped the title, and
the steps reached play on a fresh start, in 78 s.

## The live view and the video

While a recording runs, AndroidGame takes a 360-wide frame every 100 ms, encodes it as a PNG (png.ts, zlib) and hands
it to `onFrame`: the UI server publishes it on the live hub (`LiveHub.publish`, the publisher's frame layout with
`format: "png"` in its header; ui/src/parts/screen.tsx decodes by it).

The video (video.ts, `ScreenRecording`): the emulator's own `screenrecord` writes a .webm on this machine (half the
display, 12 fps: it is encoded on the CPU, and at 24 a busy machine played Hopper 5× slower while recording) into the run's folder — in parts, one ending at 175 s (the emulator stops one at 180 s) and the next
starting; stopped, the parts are joined by ffmpeg when it is installed (`-f concat -c copy`), else the first part is the
video and the rest are named beside it. It is real time: with the clock held, the game stands still in it.

## The engine shown the screen

A profile with `screen: { width }` (280–1568 px, what Jev takes) shows an engine that takes pictures (`seesImages`: Jev)
the screen too: the player asks `{ game: <state>, screen: "<ref>" }`, the picture sent as the request's asset (a base64
PNG, `TypeSafe-Danger-Zone-Images: true`), and the rules end with what `screen` is. An Android game's picture is a frame
of that width (a few ms); a page's, DevTools' screenshot. Laya and the rules decide on the state alone, and the decision
log keeps the state without the picture. A plan's questions carry no picture. TypeSafe calls images "dreamer-ready":
the request's shape may change between releases.

## Adding one in the UI

The wizard's first step takes an APK beside the URL (`#add-apk`): it is uploaded (`POST /api/android/apk`, the body the
file, 1 GB at most, written to `<runs>/apks/<uuid>.apk`) and read as `device add` reads it; the verdict names the app and
says when its native code is not the emulator's ABI. The start step is skipped (Train finds the way in first), the score
is the trainer's reading (a score expression is refused), and the game is saved as `device add` saves one —
`POST /api/games` with `apkUpload`, the APK copied into the game's folder as `<id>.apk`.

## The test game

`IBGAMER_ANDROID_E2E=1 npx jest tests/integration/android.test.ts` checks the clock (held, then exactly what the steps
asked, within the game's 16 ms step) and the way in (the dialog's views, a tap on PLAY, a tap on the title) on the
emulator, with the built APK.

`tests/fixtures/android/hopper`: a Java game built without Gradle (`node scripts/build-test-apk.js` →
`tests/fixtures/android/build/hopper.apk`; aapt2, javac, d8, zipalign, apksigner, a debug key kept across builds so a
new build installs over the last). A square jumps red blocks a Random draws; its vsync-timed loop steps 16 ms at a time,
250 ms at most a frame; `HOPPER` lines in logcat give its own time and score for measuring. `.MenuActivity` puts a
dialog and a title before play. Played with a hand-written pixels profile: paused 19, 19, 18 in 30 s; live 20, 19. Trained from nothing
(`train --no-check --engine rules --decider rules --iterations 2 --seconds 20`, 2026-10-21, after `scoreRule`): the
setup's v1 12.3 (11, 13, 13; unseen seeds 12.7; random play 6.7), the second tuning's v2 13.0 kept — every game survived
its 20 s, so the score is how many blocks came, as the tuner itself said.

## Checked on store-shaped games (2026-10-21)

Three open-source games from outside this repo, each another engine, played on the frozen clock:

- Stack Tower 3D (F-Droid `stack.tower3d`, GPL-3.0, libGDX: its own GL thread, time from System.nanoTime): the way in
  found (a tap away from its buttons); trained from nothing; 8 games of 45 s, 8,635 held steps, no crash, ANR or death
  in the log; held 2 s in play, 4 of 4,080 cells changed (its stars twinkle each frame at random).
- Piggy Bash (Unity 6, IL2CPP): read through the Unity reader, held on UnityMain; trained 2.3 → 14.7 on its score
  expression.
- BlastOff (F-Droid `com.ranger.blastoff`, GPL-3.0, Godot: native C++, time from its own native clock): the way in found
  (Start, Play, the tutorial's press); 6 games of 45 s, 5,400 held steps, no crash or ANR; held 10 s in flight 50 cells
  changed, run 3 s 187 (its flame's particles move on their own). Its first setup ran past the trainer's 30 minutes.

Laya distilled on Hopper (3,021 teacher states, 12,548 rows, one round): 13, 13, 11 on the profile's seeds against its
rules' 12, 13, 14 and random play's 3, 3, 2 — 94 % of the way; its own games agreed with the rules in all 464 states.

## Not yet

iOS (the simulator runs no App Store build).
