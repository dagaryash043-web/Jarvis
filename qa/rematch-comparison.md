# Rematch: Jarvis and Hermes Agent v1.1.0 on 20 new tasks

25 December 2026. Same local model (Muse Glimmer 1.5 30B, Q4_K_M) on one RX 7900 XTX, 65,536 token context. The rule was the one from the first rounds: more fully correct tasks wins. On a tie, Jarvis wins only if its median time is at least 20% lower and it is faster in at least 75% of the pairs.

**Jarvis won, 20 of 20 against 19 of 20.** The margin is one task and depends on how that one is judged, see below.

## Results

| | Jarvis | Hermes v1.1.0 |
|---|---|---|
| **Tasks fully correct (decides)** | **20 of 20** | 19 of 20 |
| Single checks passed | 162 of 162 | 162 of 162 |
| Median time | **101 s** | 124 s |
| Total time | **2,461 s** | 4,487 s |
| Faster in pairs | **14 of 20** | 6 of 20 |
| Reached the limit of 15 minutes | 0 | 2 |
| Text written by the model (tokens) | 75,188 | 131,031 |
| Unwanted files | 0 | 1 |

| Task | Kind | Jarvis | Hermes | Task | Kind | Jarvis | Hermes |
|---|---|---|---|---|---|---|---|
| csv-reader | code | 149 s | 227 s | template-engine | code | 247 s | 245 s |
| night-shifts | files | 102 s | 102 s | config-layers | files | 108 s | 167 s |
| rate-limiter | code | 85 s | 121 s | recurring-dates | code | 128 s | **900 s, limit** |
| customer-merge | files | 224 s | 196 s | fx-statement | files | 87 s | 95 s |
| booking-issues | code | 59 s | 115 s | loyalty-rules | code | 77 s | 127 s |
| session-report | files | 99 s | 95 s | meeting-actions | files | 68 s | 106 s |
| log-refactor | code | 122 s | 274 s | build-order | code | 147 s | 220 s |
| fifo-stock | files | 93 s | 77 s | access-review | files | 90 s | 98 s |
| ttl-cache | code | 177 s | 271 s | line-patch | code | 244 s | **900 s, limit** |
| survey-weights | files | 67 s | 70 s | timetable-clashes | files | 87 s | 83 s |

Jarvis was faster in 9 of 10 code tasks and 5 of 10 file tasks.

## How firm is the win?

Both agents wrote correct results in every task. The difference is **recurring-dates**: Hermes's code passed all checks, but it kept working until the time limit and left an extra file, `extra.test.js`, in the project. The locked grader accepts new files only in `src`, but the task text does not say so explicitly.

- **By the locked grader (the result):** 20 to 19 for Jarvis.
- **If that file is forgiven:** 20 to 20. Jarvis would then not win, because its median is 18.7% lower (20% needed) and it was faster in 70% of the pairs (75% needed).
- **If a task must also be ended within the limit:** 20 to 18 for Jarvis. In two of Jarvis's runs (template-engine, line-patch) the work was complete, but the closing message was missing. Those count as correct here, as they do for Hermes.

With 20 tasks, a difference of one or two can be chance. Together with the first rounds, which Hermes won 13 to 12 twice, the fair summary is: about equally correct, and Jarvis is usually faster on this PC.

## How it ran

- One run per task, taking turns going first. At most 15 minutes, 100 steps and 8,192 tokens per reply, temperature 0. Starting Hermes is not counted.
- In code tasks both could run `npm test`. In file tasks both could run their own JavaScript files from a folder named `scratch`, in Node's read-only mode. Everything else was refused in the same words. This is the main change from the first rounds, where calculating was not possible.
- The tasks and graders were locked by fingerprint at 1:15 am, before Jarvis was changed for the rematch. The changes to its checking and file tools were made by separate agents that were not allowed to read any benchmark tasks. The person-in-charge agent had written the tasks and also worked on Jarvis's speed and rules, so full independence cannot be claimed.
- The PC restarted after 37 of 40 runs. The last three (line-patch for Hermes, timetable-clashes for both) ran an hour later with the same code, checked by fingerprint. No finished run was repeated.
- A trial before the start showed one failure of both agents because the graphics memory was full. No run of the rematch had an error of that kind.
- Other work on the PC was avoided. Small checks may have changed single times slightly.
- One PC, one model, an unpacked copy of the official Hermes package with an empty profile in safe mode.

Raw data: `rematch-results.json` (37 runs), `rematch-results-rest-1.json`, `rematch-results-rest-2.json`, and all together in `rematch-results-all.json`. Tasks: `rematch-cases.js`. Repeat with `node qa/hard-bench.js --set rematch --hermes <hermes.exe> --limit 900 --steps 100 --out qa/rematch-results.json`.
