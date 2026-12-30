# Jarvis and Magma on a Radeon RX 7900 XTX

**Historical comparison.** The unmodified rows below describe the build before the source beta. The release candidate incorporates the tested edit and response handling changes and adds detection of repeated failed tool calls. Do not treat these timings as a new benchmark of the release commit.

Measured locally on 26 December 2026 with Muse Glimmer 1.5 30B Q4_K_M, 262,144-token capacity and FP16 KV. All times are in seconds unless marked otherwise. Results cover five small tasks and a separate fixed-output engine benchmark.

**OpenCode was the fastest unmodified agent to complete all five warmed tasks.** Jarvis was fastest on arithmetic and code tracing, but failed three strict checks. A two-change experiment recovered all three in a separate copy. The production code was left intact.

## Engine comparison

Median of three measured requests after a warmup. Each generated 256 tokens from a fresh cache. Prefill is the time spent reading the input and producing the first token.

| Input | Magma decode | llama.cpp Vulkan decode | Magma prefill | llama.cpp prefill | Magma total | llama.cpp total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 65 tokens | 44.03 tok/s | 37.23 tok/s | 0.267 s | 0.187 s | 6.061 s | 7.038 s |
| 4,685 tokens | 41.86 tok/s | 31.42 tok/s | 10.117 s | 6.798 s | 16.225 s | 14.916 s |

Magma decoded **18.3% faster** with short input and **33.2% faster** with longer input. The short request took 13.9% less time overall. The longer one took 8.8% more time because the input cost outweighed the decode advantage. The best next engine target for these workloads is prefill throughput. The 53 tok/s goal was not reached. Both servers had 262,144 positions configured. The benchmark did not fill that window.

## Application comparison

One run per configuration on the same local Magma backend. These are app server and CLI measurements. Startup costs, tool access and prompt sizes differed. A failed task can be quick. Compare accuracy before speed. An attempt total includes timeouts.

The warmed run is the primary comparison. Each app answered the same prompts in order. A file read required the exact item code. A file edit required the exact one-character change plus the requested acknowledgement. The grading clock stopped at the answer, before the harness inspected the files.

### Warmed profiles and prefix caching

| Task | Jarvis | Hermes | OpenCode |
| --- | ---: | ---: | ---: |
| Arithmetic | 1.86 s · pass | 13.05 s · pass | 6.39 s · pass |
| Predict code output | 4.49 s · pass | 15.60 s · pass | 9.07 s · pass |
| Invoice JSON | 6.44 s · format | 18.17 s · pass | 7.49 s · pass |
| Read stock file | 25.11 s · format | 78.99 s · pass | 11.81 s · pass |
| Edit pricing rule | 235.04 s · timeout | 35.04 s · pass | 14.78 s · pass |

| App | Strict passes | Median attempt | Wall total | Engine time | Prefill | Decode tok/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Jarvis | 2/5 | 6.44 s | 272.94 s | 270.29 s | 60.19 s | 39.91 |
| Hermes | 5/5 | 18.17 s | 160.85 s | 57.33 s | 30.46 s | 41.81 |
| OpenCode | 5/5 | 9.07 s | 49.54 s | 44.31 s | 22.01 s | 41.84 |

### Fresh profiles and no prefix reuse

| Task | Jarvis | Hermes | OpenCode |
| --- | ---: | ---: | ---: |
| Arithmetic | 21.96 s · pass | 35.94 s · pass | 8.39 s · pass |
| Predict code output | 17.22 s · pass | 33.12 s · pass | 10.90 s · pass |
| Invoice JSON | 31.86 s · format | 43.18 s · pass | 10.33 s · pass |
| Read stock file | 45.32 s · format | 139.21 s · pass | 24.80 s · whole stream |
| Edit pricing rule | 235.18 s · timeout | 111.27 s · pass | 34.33 s · whole stream |

| App | Strict passes | Median attempt | Wall total | Engine time | Prefill | Decode tok/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Jarvis | 2/5 | 31.86 s | 351.54 s | 315.30 s | 262.42 s | 40.81 |
| Hermes | 5/5 | 43.18 s | 362.72 s | 115.46 s | 89.31 s | 41.75 |
| OpenCode | 3/5 | 10.90 s | 88.75 s | 81.30 s | 59.16 s | 41.93 |

The fresh OpenCode file results include progress in the grader input. The actual files were correct. Treat those two labels as a measurement limitation. The warmed pass verified both final messages separately. In Jarvis, progress text was saved as part of the final message in both passes. The fresh Jarvis edit timed out while a ninth call was still running. A late 48-tool record belonging to Jarvis was excluded from the next Hermes task. The warmed Jarvis edit had 63 completed calls at timeout. The repeated prompt counters in the JSON sum many overlapping calls.

On the two warmed questions all three passed, arithmetic and code tracing, the combined times were 6.35 s for Jarvis, 15.46 s for OpenCode and 28.65 s for Hermes. The warmed Hermes file read included a 60.46 s file-tool call while the local environment was set up. Three short direct Magma controls without agent tools also passed, at a combined 43.59 decode tok/s. Direct inference cannot perform the two agent file tasks by itself.

## Compatibility experiment

A separate test copy normalized native arrays in the existing edit validator and emitted only the final answer for local tool-enabled rounds. The same access checks, edit approval and grading remained in place. The two warmed runs below used the same task order as the unmodified apps. After the initial experiment the repeat ran OpenCode and then the test copy. Hermes had one warmed run. The original three-way comparison ran Jarvis, OpenCode and Hermes before the first experimental run.

| Task | Experimental Jarvis 1 | Experimental Jarvis 2 | OpenCode 1 | OpenCode 2 |
| --- | ---: | ---: | ---: | ---: |
| Arithmetic | 1.82 | 1.86 | 6.39 | 6.56 |
| Predict code output | 4.52 | 4.50 | 9.07 | 8.98 |
| Invoice JSON | 6.43 | 6.43 | 7.49 | 7.28 |
| Read stock file | 25.25 | 25.38 | 11.81 | 11.75 |
| Edit pricing rule | 8.78 | 8.74 | 14.78 | 14.90 |
| **Total, all five passed** | **46.80** | **46.91** | **49.54** | **49.47** |
| Time in Magma | 46.52 | 46.36 | 44.31 | 44.07 |

The experiment used **5.4% less wall time than OpenCode** on average and **70.9% less than the single warmed Hermes run**. Startup accounts for the small lead over OpenCode. Inside Magma the experimental Jarvis workflow still took 5.1% longer than OpenCode. The file read remained more than twice as slow. These results are exploratory. The fixes were selected after seeing the failures, and the timing includes different runner overheads. An independent task set is needed before claiming a general lead.

Both experimental edits took four calls and produced the exact expected file. A separate run of 60 existing tests passed against the isolated copy. Its local tool path buffers a round until a tool decision is known, which can delay text appearing on screen. No product changes have been applied.

## Improvements in priority order

1. **Accept both safe forms of the edit argument.** In the warmed run, the first proposed replacement was already correct. Magma's tool parser decodes JSON-looking values into arrays. Jarvis [validates a JSON string](../server/project-files.js#L413). Normalize a native array before the existing checks, keeping the path restrictions, maximum size, unique-match check, review and approval. Regression tests should cover both representations and invalid, oversized or out-of-project edits.
2. **Separate progress and answers.** The [local OpenAI-compatible adapter](../server/upstream/openai.js#L141) emits text across tool rounds. Jarvis saved progress before both the correct JSON object and the correct item code. Send intermediate content to progress UI, and persist the final assistant response separately. Test both streamed and non-streamed tools. The experimental copy buffered local tool-enabled rounds. A production fix should preserve incremental display where possible.
3. **Detect repeated errors.** The unchanged test app made 63 completed model calls in the warmed edit attempt and left the file unchanged. Detect repeated invalid calls with the same arguments and outcome. Supply one precise schema correction and surface a useful error if the agent makes no progress. The 235-second ceiling here belongs to the benchmark.
4. **Reduce prompt overhead.** Jarvis offered 37 tools on simple questions and 48 inside a project, versus 4 in restricted Hermes and 6 in restricted OpenCode. Avoid sending irrelevant schemas, keep the shared prefix stable and test tool discovery before trimming any capabilities. In Jarvis the first project prompt reused zero tokens. Its follow-up reused 7,879 tokens. Measure time to first visible answer as well as decode speed.
5. **Make public performance claims reproducible.** Randomize app and task order over more projects and run several repetitions per pair, including failed and interrupted calls. Compare successful work and wall time, and report the model, device, backend, tool policy, cache state and task pass rate. Test long conversations and retrieval near capacity before making full-window quality claims. The older [locked coding comparison](final-comparison.md) used a different engine and 65,536-token context. Hermes won 13 to 12 on completed tasks in each round, despite Jarvis's lower median time.

## Before a public repository

- **Assemble a clean checkout.** At the start of testing, 176 files were tracked and 193 other non-ignored files were untracked. Current tracked server sources directly imported at least 45 untracked files, and public sources imported 21. Review the intended files individually, including the Magma adapter, launcher, tests and patch. No remote was configured. A push of the existing commits would omit this work.
- **Package the engine.** The test machine has a separate Magma source tree. The original Magma setup notes are in [the local integration guide](magma.md). The [launcher](../tools/magma.py) and historical patch alone cannot recreate it. Provide a pinned source release or documented dependency, replace hard-coded Windows user and drive paths in the engine and scripts, and test installation on a second machine. State the supported AMD runtime, OS and memory requirements.
- **Choose explicit licenses and document origins.** Neither source tree included a top-level license file at review time. Review copied reference code, dependencies, icons, the bundled catalog, GPU components and model terms separately. Keep weights, runtime binaries, credentials, logs, chat histories and personal paths out of the first public source release.
- **Check the actual release contents.** A limited common-pattern scan of 391 reachable text blobs across 17 local commits found no matches. The current source scan flagged a dummy key fixture. A full security audit remains outstanding. Put the local work directory exclusion into the shared ignore file, inspect the staged diff and scan the final tree and history. The current work directory exclusion is local to this checkout.
- **Gate release on clean-install tests.** Run dependency installation from the lockfile and the complete test suite from a fresh clone. Add CI for local service discovery and offline behavior, strict responses, edit permissions and retries. Document the approval model, network use, local file access and vulnerability reporting. The targeted run on this working tree passed 106 tests covering Magma, context, upstream providers, permissions and file handling.

## Reproducing the comparison

The [measurements and fixtures](muse-local-results.json) include every user prompt, the two sample files, the target edit and per-task counters. The only model was Muse Glimmer 1.5 30B Q4_K_M on one RX 7900 XTX. The model was loaded once per configuration and requests ran serially. No account or external inference service was used.

### Application runs

- Jarvis used the production server, a temporary data directory and the local chat streaming route. File tasks had an attached test project. The harness allowed project reads and the requested edit. It denied other approvals, including the optional calculator request on the invoice. This file-only policy applied in both the stock and experimental runs. The computed balance was correct in both.
- The installed Hermes Agent 1.0.2 ran in quiet safe mode with its file toolset, a custom local provider, and isolated profiles. A blocked provider catalog lookup and local environment startup added substantial time on the fresh runs. The results apply to this Windows setup.
- OpenCode used the desktop app's bundled CLI 2.6.4 in standalone JSON mode. Only the local compatible model was configured. File read, glob, grep and edit were allowed. Outside-project access was denied. A preliminary run sent no model request because the test client stalled during setup. That attempt was excluded.
- Both CLIs started a process per prompt. Jarvis started a temporary server per task in a Node process that could reuse imported modules. Wall time includes measured app setup, tool time and response delivery, excluding model load, fixture creation, grading and GUI painting. Engine time covers the model requests, including prompt processing. It excludes most application startup and tool execution. The engine can still be working when a client times out, so completed-call figures for timeouts are lower bounds.
- All three used the same Magma service, greedy sampling, seed 42, a 2,048-token output ceiling per call and a 235-second task timeout. The apps kept their own prompts, tool schemas and policies. This is a comparison of local agent workflows on a shared backend. It does not rank default cloud services or measure GUI responsiveness.
- The fresh-profile pass cleared the prompt cache on every call and used a new profile per task. The warmed pass first sent a short untimed prompt per app, reused each app's profile, allowed normal prefix caching within that app and used new task folders. The warmed run also rejected Hermes network lookups immediately via a local proxy. These conditions change together. The timing difference between passes cannot be attributed solely to caching.
- The grader trimmed whitespace and required exact replies, except that JSON could have any valid key order or whitespace. It also compared both files after normalizing line endings. A correct calculation wrapped in prose fails JSON validation. For OpenCode the initial pass concatenated all text events, including progress, so its fresh result is a whole-stream check. The warmed grader used the last text-bearing assistant message. Jarvis was graded on its saved final answer and Hermes on quiet CLI output in both passes.

### Engine runs

Use [the engine benchmark](muse-engine-bench.py) with each local server separately. It requires the Magma tokenizer, the same weights and a free GPU. Set both servers to one slot, 262,144 tokens and FP16 KV. The tested Magma configuration used HIP graphs, rocBLAS and prefill chunks of 512. The reference was llama.cpp b11669 Vulkan with flash attention and all layers requested on GPU. Windows reported approximately 19.0 GiB of dedicated and 2.1 GiB of shared GPU memory for the reference process during the run. Use the identical GGUF for both.

```powershell
python -IBu qa/muse-engine-bench.py magma --root MAGMA_PARENT --model MODEL.gguf --out magma-local.json
# Stop Magma before loading the reference server.
llama-server -m MODEL.gguf -ngl 99 -c 262144 -np 1 -fa on -ctk f16 -ctv f16 --host 127.0.0.1 --port 3219 --no-webui --no-warmup --no-cache-prompt -cram 0 --no-context-shift --fit off
# In another terminal after the server is ready
python -IBu qa/muse-engine-bench.py llama --root MAGMA_PARENT --model MODEL.gguf --out llama-local.json
```

The benchmark uses the Muse chat template once, sends it to Magma as raw text and passes the same encoded IDs to llama.cpp. It checks token counts and context, discards one warmup and times three generations of 256 tokens per input size. Both rates use the 255 steps following the first token. The first token is produced during prefill. Decode includes internal model tokens. End-to-end request time includes prefill and local HTTP overhead. This is a throughput test. It does not establish answer equivalence or retrieval quality at a filled 262K window.

