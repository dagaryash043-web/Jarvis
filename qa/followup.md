# Project work follow-up

The [original 50-task comparison](results-50/README.md) remains 48/50 for each agent. We selected six cases after reviewing that run. This is a diagnostic sample, so these times cannot establish an overall speedup.

## First retest on 30 December 2026

The two outer columns come from the [original pairs](results-50/pairs.json). Only the middle column was rerun. A task must finish without a runner error, pass every graded check and preserve protected files. Test counts describe the grader's checks. They do not establish correctness on inputs the grader never tried.

| Task | Original Jarvis | Revised Jarvis, first retest | Original Hermes Agent |
| --- | ---: | ---: | ---: |
| `quality-gate` | 3/3 in 231.8 s | 3/3 in 23.8 s | 3/3 in 28.5 s |
| `support-handoff` | 3/3 in 86.1 s | 3/3 in 25.5 s | 3/3 in 34.6 s |
| `contract-versions` | 4/4 in 178.4 s | 4/4 in 84.5 s | 4/4 in 101.8 s |
| `long-log` | 5/5 in 114.6 s | 5/5 in 103.1 s | 5/5 in 100.1 s |
| `many-callers` | 8/9 in 238.5 s | 8/9, call limit at 330.6 s | 9/9 in 597.4 s |
| `line-patch` | 7/7, timeout at 900.1 s | 6/7, call limit at 271.8 s | 7/7 in 711.5 s |

The four file tasks took 236.9 seconds combined, down from 610.9 seconds in the original Jarvis run. Each completed with a single patch. The first two had 11 patch errors between them in the original run and none here. The contract comparison used two reads and no search calls. The log task used the file tools without requesting unrelated command output. This one sample cannot isolate the effect of any single change.

Both coding tasks failed. The first missed the list-formatting check, which has an ambiguity described in the original report. The second missed undo behavior. The two attempts recorded 88 and 95 command calls, respectively. Test durations varied across repeated passes, so the controller treated identical outcomes as new information.

## Changes after the first retest

The controller now ignores common test-runner timings when comparing repeated test results. Reviewers still see measured times. A passing test gives the worker a reminder to use that result and move on. An edit invalidates earlier test evidence. When the task requires `npm test`, a fallback to `node --test` does not establish that the requested command passed.

The release also handles array and string patch arguments consistently, validates required quoted text before writing, keeps explicitly retained files protected across follow-ups and tracks search coverage across paginated results.

## Two coding tasks rerun after the fixes

The final application revision was tested on both coding cases with the same graders, time and call limits. Neither completed. No protected files changed.

| Task | Independent checks | Work time | Command calls before → after | Outcome |
| --- | ---: | ---: | ---: | --- |
| `many-callers` | 8/9 | 383.5 s | 88 → 5 | Four list pages retained a leading plus sign. Jarvis paused on a duplicate edit. |
| `line-patch` | 6/7 | 900.1 s | 95 → 18 | Undo failed. Repeated attempts to patch the file ran into mismatched text and unchanged edits. The task timed out. |

Fewer commands did not improve the scores. The undo result regressed from the original 7/7 file checks, although that original attempt also timed out. The four file tasks were measured on the intermediate revision only. The three additional tasks were checked offline with fixtures only. No new 50-task head-to-head score was calculated.

## Reproduction

Use the [original setup instructions](benchmark-50.md) with a disposable local profile. Use output paths outside a public checkout. Raw reports can include local paths, error messages and generated content.

```sh
node qa/hard-bench.js --set followup --clients jarvis --steps 100 --limit 900 --out followup.local.json
node qa/hard-bench.js --set followup --only many-callers,line-patch --clients jarvis --steps 100 --limit 900 --out coding.local.json
node qa/hard-bench.js --set transfer --clients jarvis,hermes --steps 100 --limit 900 --out transfer.local.json
```

The first retest used an intermediate revision before the loop fixes. The current commands exercise the checked-out revision. The [three additional tasks](transfer-cases.js) cover an interface migration and two structured reports. Their offline tests exercise the graders with incomplete projects and reference answers. They are separate from the published 50.

The GPU run used local Muse Glimmer 1.5 30B Q4_K_M on an RX 7900 XTX with 53 GPU layers, temperature zero, a 65,536-token benchmark context and an 8,192-token generation budget. The desktop context setting is independent. Time runs from the first model call through the last, including intervening tools. Startup is excluded. Local tests and packaging overlapped part of the run. Jarvis counts streams and tool requests in the benchmark, while Hermes counts completions. An agent can request several tools in one completion, so the 100-call limits are not equivalent. The benchmark limit is separate from desktop task settings.
