# Test: the game's edge cases (src/edge/)

`ibgamer test <game> [--cases n] [--seconds n] [--seed n] [--profile-version n] [--note "…"]`, or **Test** in the UI
(`POST /api/runs` `{ kind: "test", gameId, cases?, gameSeconds?, seed?, version?, note? }`, `RunKind.TEST`). It tests the
GAME, not the player: no engine plays, no profile is changed. The trainer is asked as an expert tester.

The trainer decides what to try and how many: nothing about any game is written here, and the UI sends no note (the notes
for the trainer are about playing). Stages 2 to 4 run in rounds of at most 12 cases (`ROUND_CASES`: more scripts in one
reply risk its being cut off), each planned from the results before it and what was named in `more`, until `more` is
empty, no case is given, or `cases` (else `MAX_CASES`) is reached.

`EdgeTester.test` (edge-tester.ts), in five stages (its own `RunProgress`):

1. **The normal play**: the page's code collected (`collectPageCode`, shared with the page reader), then the profile's
   rules as code play as long as any case may (so its end screen is seen), with pictures and samples. Every other picture is compared with these, and they are
   judged themselves (the result `normal-play`).
2. **The plan** (`planPrompt`): the cases, each with a script, what a right game does and what the pictures must show;
   `watch`, one page expression read beside the raw input for what the cases need (`watchedRead`: neither one's error
   costs the other); `more`, cases named for the next round. Checked before it costs a play each: `watch` on the page, each
   script on the first ticks; what fails is written again once.
3. **The tries**, one after the other, each a fresh load. The script (drive.ts) runs once a tick in the sandbox:
   `null` leaves the tick to the rules (they bring the game to where the case begins), else it holds, presses, clicks,
   points, asks for a picture, says `happened`. `readDrive` takes a player's inputs only. A case may name a seed, a finer
   tick, another window size, or go on past the game's end (`afterOver`).
4. **Again**: the scripts that never said it happened, or said so when the judge sees it had not (`missed`), are written again from their readings and tried once more, or the
   trainer says why the game never lets it happen.
5. **A second look**: each case with a finding is tried once more; a finding carries `again` (seen twice or not).

The judgements (`judgePrompt`) run beside the tries, three at a time, from the pictures (Read) and the thinned readings:
behaviour and what is drawn, always both. A verdict is `bug` exactly when there are findings (`judgementOf`); the page's
own errors are a finding whatever the judge says, "game time ran short" (this app's clock) never is.

Kept in the run's folder: `edge-report.md` / `.json`, `plan.json`, `prompts/`, `cases/<id>[/again|/second]/` (`shot-N`,
`try.json`: every tick). The report is `record.edge`, shown on the game's **Faults** page.

## Small faults

`low` (`EdgeTestOptions`): faults of low severity are reported. Off unless the UI's Settings turn it on (**Show low
faults**, `tests.lowFaults` in `~/.ibgamer/settings.json`: src/config/settings.ts) or `--low-faults` does. It is the
test's own setting, not a filter of the page's: off, the judge is told small faults are no findings (`LOW_LEFT_OUT`),
one given as low all the same is dropped before the second look (`withoutLow`), and the page never says that any were
left out. A test kept with them shows them only while the setting is on (`reportWithoutLow`, the record unchanged).

## A fault's video

Every try is recorded (`startRecording`, after the start) with marks of the clock and the game's time side by side; a
try without a finding lets its recording go. clip.ts cuts 5 to 8 seconds around each finding's moment (its picture's
game time, else when it happened): 5 s before, 3 s after, `fault-N.mp4` beside the pictures, `finding.clip`
`{ file, seconds, momentAt }`. The frames are put back on the game's time (ffmpeg's concat), so a pause for a picture is
no pause in it. Without ffmpeg the whole recording is kept and `part` names the seconds to show.

A game that ran over 1.6 times as fast as the clock is choppy at the recorder's 25 frames a second: its clip is taken
from the second look, played in real time. A finding not seen again keeps the clip of its first try.

`ibgamer film-faults <run>` makes the videos of a kept test: each case with a fault is played again as `try.json` says
(its watch expression from there, else from `plan.json`), the clip marked `later`; one that does not happen again has none.

A verdict is a model's reading of still pictures and numbers: look at the pictures before a finding is called a bug.
Some games do not replay a seed frame for frame, so there `again: false` can be chance.
