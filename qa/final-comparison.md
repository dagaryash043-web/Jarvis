# Eight locked tasks: Jarvis and Hermes Agent

Both agents used the same local model (Muse Glimmer 1.5 30B, Q4_K_M) on one RX 7900 XTX, already loaded, with a 65,536 token context. The eight tasks and their graders were locked before Jarvis was changed for them. The rule was fixed before the first run: more fully correct tasks wins. On a tie, Jarvis wins only if its median time is at least 20% lower and it is faster in at least 75% of the pairs.

**Hermes won both rounds by one task.** Jarvis was faster in both.

## Results

| | Jarvis | Hermes v1.0.2 | Jarvis | Hermes v1.1.0 |
|---|---|---|---|---|
| **Tasks fully correct (decides)** | 12 of 16 | **13 of 16** | 12 of 16 | **13 of 16** |
| Single checks passed | 117 of 124 | 113 of 124 | 119 of 124 | 119 of 124 |
| Median time | 107 s | 169 s | 152 s | 175 s |
| Total time | 2,976 s | 3,972 s | 2,966 s | 4,220 s |
| Faster in pairs | 14 of 16 | 2 of 16 | 14 of 16 | 2 of 16 |
| Correct if either reading of two loosely worded checks counts | 14 of 16 | 13 of 16 | 14 of 16 | 14 of 16 |
| Unwanted file changes | 0 | 0 | 0 | 0 |

Seconds for pass 1 and pass 2. Points only where checks were missed.

| Task | Jarvis | Hermes v1.0.2 | Jarvis | Hermes v1.1.0 |
|---|---|---|---|---|
| expression-language | 681 (10/11), 443 | 514, 572 | 476, 469 | 396, 663 |
| long-module | 108, 105 | 123, 175 | 119, 150 | 165, 178 |
| many-callers | 255 (8/9), 346 | 341, 401 | 260 (8/9), 271 (8/9) | 434 (8/9), 427 |
| account-replay | 140, 176 | 219, 187 | 160, 178 | 346, 602 |
| contract-versions | 98, 91 | 111, 91 | 95, 94 | 106, 96 |
| timesheet-rules | 69 (4/6), 69 (3/6) | 148 (2/6), 150 (4/6) | 70 (4/6), 84 (5/6) | 126 (4/6), 133 (4/6) |
| config-migration | 77, 82 | 99, 98 | 85, 84 | 96, 95 |
| three-logs | 132, 104 | 164, 581 (0/5) | 154, 217 | 173, 184 |

## What went wrong

- **timesheet-rules:** both agents failed it in every run. The answer key was recalculated separately from the raw data and is right. Both made mistakes when working out many rows without a calculator, which neither was allowed to use.
- **many-callers, "list pages show euros":** the pages used to show a plus sign as well. The task says that only the currency changes, so keeping the plus is a fair reading, but the locked grader expects it gone. Both agents missed this check, in different runs.
- **expression-language, "numbers and spaces":** for `5.` Jarvis reported the error after the end of the text (3), the grader expects the dot (2). The written rule supports either.
- **three-logs, Hermes v1.0.2:** it searched one log 95 times, reached the limit of 100 steps and wrote no answer.

The last row of the first table counts both readings for both agents (`qa/final-recheck.js`). It was added after Jarvis's v1.0.2 failures were seen and before the full v1.1.0 run, so it is extra information and not the result.

## How it ran

- Two passes over eight tasks, taking turns going first. At most 15 minutes, 100 steps and 8,192 tokens per reply, temperature 0. The clock runs from the first to the last model call, so starting Hermes (about 20 seconds each time) is not counted.
- Both had file tools and one command, `npm test`. All others were refused in the same words. One change was made to the runner before the first round: Jarvis's new shell tool may run `npm test`, as Hermes's terminal already could.
- Hermes v1.0.2 was the installed Microsoft Store version. v1.1.0 was the official package (signed by Nous Research), unpacked beside it with its own empty profile. Both ran in safe mode with their file and terminal tools.
- Jarvis's code was the same in both rounds, checked by fingerprint.

## Limits

- One PC, one model, two nearly identical passes. A difference of one task in 16 can be chance.
- An earlier v1.1.0 run was stopped after 23 of 32 runs, by the user or the app. It stood at 10 of 12 for Jarvis and 8 of 11 for Hermes. The run above started from the beginning and is the one that counts. The stopped one is kept in `final-results-hermes-1.1.0-stopped.json`.
- Small extra work ran on the PC during the v1.1.0 round, among it a file search during the first minutes, a slow download, three short browser tests and several test runs. It may have changed single times slightly. It cannot have changed correctness checks.
- Hermes's requests went through a small server written for this test. Part of its extra reading time may come from that.
- The author of the tasks also worked on Jarvis. The tasks were not used for tuning.

Repeat with `node qa/hard-bench.js --set final --passes 2 --limit 900 --steps 100 --out qa/final-results.json` and add `--hermes <hermes.exe>` for another version. Raw data: `final-results.json`, `final-results-hermes-1.1.0.json`.
