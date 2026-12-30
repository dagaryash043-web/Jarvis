# Jarvis and Hermes Agent on 50 tasks

**Both agents completed 48 of 50 tasks.** Jarvis finished faster on 36 of the 46 tasks both solved. Hermes completed two more coding tasks. Jarvis completed two more file tasks. This is one local run on public fixtures, so the result does not establish a winner for general agent use.

[Individual results](results.md) · [Anonymized data](pairs.json) · [Interactive report](comparison.html) · [Reproduction guide](../benchmark-50.md)

Open the HTML file locally to filter results by category, speed and outcome. It requires no server or account.

| Measure | Jarvis | Hermes Agent |
| --- | ---: | ---: |
| Tasks completed without error | 48 / 50 | 48 / 50 |
| Coding | 15 / 17 | 17 / 17 |
| File and analysis tasks | 33 / 33 | 31 / 33 |
| Correct files, including a timeout | 49 / 50 | 48 / 50 |
| Unwanted changes to protected files | 0 | 0 |
| Faster on shared successes | 36 / 46 | 10 / 46 |
| Median work time on shared successes | 88.3 s | 99.3 s |
| Total work time on shared successes | 71.9 min | 94.7 min |
| Generated tokens across all attempts | 171,531 | 207,925 |

On each shared success, we measured the fraction of Hermes work time saved by Jarvis. The median was **19.0%**. The median of the individual Hermes-to-Jarvis time ratios was **1.23×**. These paired measures differ from the ratio of the two separately calculated median times. All four pairs containing a failure were excluded from timing comparisons. The performance numbers describe agent work, not inference throughput.

## What Jarvis should improve

1. **Leave time to verify changes.** On `line-patch`, the saved files passed all seven independent checks. The requested test was aborted at 900 seconds. Hermes finished in 711.5 seconds. Track remaining time when a task has a deadline, run the first useful check earlier and distinguish saved changes from confirmed success.
2. **Verify behavior across all callers.** On `many-callers`, Jarvis passed two visible tests and eight of nine independent checks. Four list pages kept a leading plus sign on positive amounts. The previous array callback received two extra arguments, so the old code accidentally enabled positive signs. The prompt asked to keep previous text and fix the currency. The grader also required unsigned positive amounts. We kept the original verdict and flag the ambiguity. Add a concrete before-and-after example to a future version of the prompt and test every affected type of caller.
3. **Recover from invalid edits.** On `quality-gate`, Jarvis produced nine patch errors before returning the correct small JSON file. It took 231.8 seconds versus 28.5. Two more patch errors appeared on `support-handoff`. Check the proposed JSON and file state before patching. After a mismatch, reread the file and check whether the intended content is already present.
4. **Reduce repeated file lookups.** Jarvis made 12 separate searches on `contract-versions` and took 178.4 seconds versus 101.8. On `long-log`, it requested command output before running a command. Distinguish text files from captured command output, reuse earlier reads and group related searches. The trace records the search operations, without enough detail to claim they all had identical queries.

These are follow-up recommendations. The measurements above use the unchanged application snapshot.

## Where Hermes missed

Hermes passed four of six checks on `timesheet-rules`. It missed two employee totals. On `three-logs`, it made 95 searches against the database log and reached the call budget without passing a check. Jarvis passed both tasks. Neither agent changed protected files in this run.

## Test conditions and limitations

- The run took place on 29 December 2026 from 07:54 to 12:19 UTC, including loading, warm-ups, startup, recovery and cleanup between attempts. Jarvis used source revision `ea5b7934b8c391a8add8997de625ac4a4ef1cb61`. Hermes Agent was the installed Windows CLI, v1.0.2 stable. Later changes to the runner and documentation did not alter the application or the graders.
- Windows x64 build 26300.10251, Node.js 24.21.0, AMD Radeon RX 7900 XTX, 24 GiB VRAM, driver 32.0.32031.5009. Both clients shared one loaded Muse Glimmer 1.5 30B Q4_K_M GGUF via llama.cpp and Vulkan with 53 GPU layers, a 65,536-token context, temperature zero and up to 8,192 generated tokens per model call. See the [model hash and setup](../benchmark-50.md).
- The command was `npm run bench:50` with a private output path. Each attempt had 900 seconds of work and a budget of 100 calls. The agent starting each task alternated. Each client received the same task, fixture and command restrictions in a separate project. Jarvis ran through its work endpoint. Hermes used a temporary profile and a loopback adapter with file and terminal tools. Their system prompts, tool interfaces and orchestration differ. Network access to remote models was excluded.
- After 13 attempts a malformed Windows gateway lock interrupted the runner before a grade was saved for the Hermes inbox task. The original 13 entries were preserved exactly. A runner-only change saved grades before helper cleanup and supported checkpoint recovery. Both clients repeated an unscored warm-up in new temporary profiles. Only the unsaved attempt was repeated. All 100 counted rows are unique, including the failed runs.
- Graders rejected the 50 initial projects and accepted all 50 reference answers. The original scorer and a separate calculation agreed on the totals. All 98 fully retained outputs reproduced their original file grades. Both `long-module` outputs exceeded the trace's 20,000-character limit. Their original live grades used the full files. No missing content was reconstructed.
- The clock starts at the first model call and stops at the end of the last one. Startup, model loading and teardown are excluded. Browser tests and CPU video encoding ran during part of the benchmark. Individual timings can vary.
- This measures the agents on coding and file tasks. It does not compare app responsiveness, live web research, messaging, desktop automation, model quality at long context, Magma, or token speed at 262K. Use repeated runs, new holdout tasks and the same machine before making broader claims.
