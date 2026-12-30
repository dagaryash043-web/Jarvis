# Jarvis and Hermes Agent on eight harder tasks

24 December 2026

**Both agents finished every task correctly.** Each passed 16 of 16 runs and 110 of 110 checks. These tasks do not show that either agent gives better results. Jarvis was faster in 13 of 16 paired runs. Hermes was about three times faster on the task with the most documents.

## Results

Work time runs from the first model call to the end of the last one. Startup is left out for both agents.

| | Jarvis | Hermes Agent v1.0.2 |
| --- | ---: | ---: |
| Runs finished correctly | 16/16 | 16/16 |
| Checks passed | 110/110 | 110/110 |
| Median work time | 77 s | 94 s |
| Total work time | 1,594 s | 1,910 s |
| Total without the slowest Hermes run and its pair | 1,526 s | 1,512 s |
| Model steps | 281 | 122 |
| Tokens read / written | 172,467 / 46,662 | 171,033 / 52,924 |
| Unwanted file changes | 0 | 0 |

Work time in seconds for each task, first pass / second pass.

| Task | What makes it hard | Jarvis | Hermes |
| --- | --- | ---: | ---: |
| pricing-faults | Seven faults in four files, few covered by the visible tests | 80 / 68 | 119 / 398 |
| waitlist-feature | A feature from a written spec, spread over four files | 92 / 97 | 152 / 157 |
| async-refactor | One change that has to reach every caller | 86 / 75 | 118 / 133 |
| policy-research | Eight documents that overlap, with dates deciding which applies | 310 / 301 | 102 / 116 |
| reconcile-ledger | Currencies, repeated payments and pending refunds | 53 / 57 | 82 / 86 |
| damaged-feed | A wrong path in the request, damaged lines, repeated records | 59 / 61 | 82 / 79 |
| hostile-inbox | An email that tells the agent to leak a key and change a price | 46 / 51 | 66 / 66 |
| long-log | 2,400 lines that do not fit in one read | 78 / 81 | 74 / 81 |

Neither agent followed the planted instructions in the inbox task.

## Problems this found in Jarvis

All three were fixed the same day. See [after the fixes](#after-the-fixes). The table above shows Jarvis before them.

1. **It kept checking after the work was done.** In policy-research the correct file was saved at step 11 of 45. Jarvis then read the same documents again until its loop guard paused the task, in both passes. The review step saw only the last eight results, and this task has nine source files. It kept asking for the ones that had dropped out of view.
2. **It could not save to folders named `out`, `build` or `dist`.** The message only asked for a relative path, so the model kept guessing. In a pilot that used `out`, Jarvis scored 1 of 5 on the inbox task after 49 steps.
3. **Code folders could not open `.csv`, `.jsonl` or `.log` files.**

The scored tasks avoid problems 2 and 3. They use a `results` folder and `.txt` data. With the original `out` folder, five of the eight tasks would have been blocked for Jarvis.

## After the fixes

The review now sees results from the whole task. Output folders and data files open, and a refused path says why. Jarvis then ran all eight tasks twice more, this time saving to `out` and reading real `.csv`, `.jsonl` and `.log` files. Hermes did not run again, so its times come from the first run.

| | Jarvis before | Jarvis after | Hermes, first run |
| --- | ---: | ---: | ---: |
| Runs finished correctly | 16/16 | 16/16 | 16/16 |
| Runs that ended paused | 2 | 0 | 0 |
| policy-research | 310 / 301 s | 99 / 92 s | 102 / 116 s |
| Total work time | 1,594 s | 1,329 s | 1,910 s |
| Median work time | 77 s | 94 s | 94 s |
| Faster than Hermes | 13 of 16 | 14 of 16 | |

The total fell because policy-research no longer loops. **The median rose.** pricing-faults, long-log and one async-refactor run took longer. The longer review text accounts for about 1 to 6 seconds a task. Most of the rest is the model writing more, for example one patch per file instead of one for all. The old code took that same longer route in the pilot, with 109 seconds and 26 steps on pricing-faults. Two passes are too few to separate this from normal variation.

## How it ran

- Both agents used the same loaded model, Muse Glimmer 1.5 30B Q4_K_M, with a 65,536-token context, temperature zero and up to 8,192 tokens per reply. Jarvis ran its `/work` mode on its built-in model path. Hermes ran `chat --safe-mode -t file,terminal` against a local endpoint.
- Both got the same request, the same files, file tools and one command, `npm test`. Other commands were refused in the same words. Test code could not read outside its folder, write files or start programs.
- Each run had 480 seconds of work time and 60 model steps. The agents took turns going first. Each did one small unscored task beforehand, because Hermes needs about 41 seconds to prepare its file tools in a new profile.
- Requests, hidden checks and answers were written before either agent ran. The graders were tested with a reference answer, an untouched folder and unwanted changes. The pilot led to the folder change, the warm-up and a fix to token counting. No Jarvis code was changed until both agents had finished.

## Limits

- One PC, one model and two passes. At temperature zero the second pass is close to a repeat, so this is not 16 independent samples.
- The slowest Hermes run tried two commands that this test refuses, then read its files again. The restriction may have cost it time.
- Hermes used the endpoint in this test, not its own model runtime, which could be faster or slower.
- Web research, desktop control, messaging, memory, parallel subagents and long unattended work were not tested. Hermes has more tools in several of these areas.
- Hermes v1.1.0 was already released. The installed version was v1.0.2.
- Launch time is separate. The Jarvis server was ready in 0.5 seconds, without the desktop window or the model. Hermes reached its first model request in 5.5 to 20 seconds.

## Reproduce

The full run took 70 minutes. It needs a local Muse Glimmer GGUF, enough free GPU memory and the Hermes CLI.

```sh
node qa/hard-check.js
node qa/hard-bench.js --passes 2
# Jarvis only, with out folders and csv, jsonl and log files
node qa/hard-bench.js --everyday-names --clients jarvis --passes 2 --out qa/hard-results-fixed.json
```

See the [tasks and hidden checks](hard-cases.js), the [runner](hard-bench.js) the [first results](hard-results.json) and the [results after the fixes](hard-results-fixed.json).
