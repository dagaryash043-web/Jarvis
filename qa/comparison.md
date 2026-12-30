# Jarvis and Hermes Agent on six local file tasks

24 December 2026

A later run with [eight harder tasks and startup left out](hard-comparison.md) also ended in a tie on correctness.

Both agents finished all six tasks and passed all 24 checks. Jarvis in its default mode finished each task faster in a separate repeat. In the paired run with automatic planning enabled, Jarvis had a lower total time and Hermes had a lower median. This comparison supports using the default Jarvis mode for short tasks with a clear output. It leaves the question of overall agent quality open.

## Results

Times are in seconds. Model time is included in the total.

| Client | Finished | Checks | Total | Median task | Model time | Model calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Jarvis, default | 6/6 | 24/24 | 109.861 | 18.363 | 97.330 | 12 |
| Jarvis, automatic planning | 6/6 | 24/24 | 290.784 | 50.063 | 283.679 | 24 |
| Hermes Agent | 6/6 | 24/24 | 331.836 | 47.356 | 165.763 | 18 |

| Task | Jarvis default | Jarvis with planning | Hermes Agent |
| --- | ---: | ---: | ---: |
| Compute overdue balances | 20.413 | 50.882 | 111.452 |
| Clean a mailing list and honor opt-outs | 15.485 | 49.244 | 37.392 |
| Identify on-call breaches | 21.244 | 56.387 | 56.547 |
| Find shared meeting slots | 23.004 | 62.927 | 51.451 |
| Merge a release configuration | 13.402 | 34.369 | 43.261 |
| Repair checkout shipping code | 16.313 | 36.975 | 31.733 |

The first Hermes task spent 85.611 seconds outside the model, including startup. For the other five tasks combined, Hermes took 220.384 seconds, Jarvis with planning took 239.902 seconds and Jarvis in default mode took 89.448 seconds. Both clients used their own file tools and launch paths. The timing difference cannot be attributed entirely to model speed.

## What the test covered

Both programs received identical instructions and copies of each fictional source file. Jarvis ran through its background tasks API. The installed Windows Hermes Agent CLI (package 2026.8261.190.0) ran with `chat --safe-mode -t file`. The [comparison runner](real-world.js) alternated which client went first. Each client had its own temporary profile with an empty workspace at the beginning of each job. A [local provider](muse-provider.js) served Muse Glimmer 1.5 30B Q4_K_M on the same Radeon RX 7900 XTX with 53 layers on the GPU, a 65,536-token context, temperature zero and seed 1. Every task started with a fresh model context. The app's usual 262,144-token setting was unchanged.

The provider limited model tool calls to reading the named files and writing the designated output. Each task had 180 seconds including client startup, 16 model requests and 1,536 generated tokens per request. Elapsed time excludes loading the shared model and grading. Model time measures the local generation calls, including processing prompts. The difference includes client launch, setup, tool execution, validation and shutdown.

The [six cases and grading rules](real-world-cases.js) were fixed before comparing clients. To finish, a client had to return successfully, use read and write tools, preserve the input, leave only the original and requested output, and pass all four groups of content checks. JSON and CSV were compared as parsed data. Nine test inputs in four groups checked the repaired JavaScript function in an isolated QuickJS runtime. The checks measure the specified behavior on these inputs.

## Limits and other checks

- This was a single paired pass on one PC, plus a separate run of Jarvis with automatic planning off. The separate run was outside the alternating order. Startup costs and other system activity can change the timings. These short tasks did not compare web research, live desktop operations, long-running autonomy or cross-session learning.
- An earlier 262,144-token pilot under memory pressure was stopped after both agents exceeded deadlines on the on-call and scheduling cases. A 16,384-token configuration was below the installed Hermes client's minimum. A GPU allocation attempt also failed before scoring. The recorded scores use the full 65,536-token runs after adjustments to Jarvis task execution. They cannot establish performance at the app's normal context size.
- Jarvis passed three additional local memory checks. It matched two paraphrases and declined a question for which no example supplied an answer. These checks do not contribute to the comparison scores.
- The Jarvis regression suite initially passed 284 of 286 tests. Two desktop tests timed out under load. The Windows UI Automation test passed on retry. The Electron chat and settings test timed out on its first retry and passed when run alone. No timeout or assertion was relaxed for the reruns.

## Reproduce

Run with a local Muse Glimmer GGUF, enough free GPU memory and the Hermes CLI available on the search path. The first command compares both agents and checks Jarvis recall. The second repeats Jarvis with automatic planning off.

```sh
node qa/real-world.js --reuse-profile --check-memory
node qa/real-world.js --reuse-profile --jarvis-only --direct
```

The [machine-readable results](comparison-results.json) include task timings, model requests, tool names, checks and generated file contents.
