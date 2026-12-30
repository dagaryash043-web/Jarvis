# Muse Glimmer on Magma

This optional local backend uses the original Muse Glimmer 1.5 30B Q4_K_M model and FP16 keys and values on the RX 7900 XTX. The existing Jarvis GGUF engine remains available.

## Windows installer

The installer includes Magma and an isolated Python runtime. Install compatible AMD HIP and rocBLAS libraries. In **Settings → Model store**, download Muse Glimmer 30B or use the matching local file. Close other GPU servers and unload any active GGUF. Choose **Start Magma**, wait for the 262K readiness check, then **Use Magma**. **Stop Magma** stops a server Jarvis started. A separate terminal server stays under your control. Starting or stopping the backend does not delete weights.

## Running from source

1. Close other GPU model servers and exit Jarvis if its built-in GPU model is loaded. Only one copy fits.
2. Place the Jarvis and Magma checkouts side by side. From Jarvis run `npm run magma -- --check`. Use Python 3.14 with AMD HIP and rocBLAS. Set `JARVIS_MAGMA_ROOT` to the Magma repository root for a different layout. Use `--model` to point to the original GGUF if moved.
3. Run `npm run magma`. Wait for the ready message before opening Jarvis. The cold disk load can take several minutes. Keep the terminal open.
4. In Jarvis, choose **Muse Glimmer · Magma 262K**. This sets the local server URL to `http://127.0.0.1:3218/v1`. The choice uses the local OpenAI-compatible chat path. Features specific to Jarvis's built-in GGUF runtime, including its dedicated GPU monitor and GGUF-only commands, remain separate.
5. Press Ctrl+C in the Magma terminal to release the GPU before switching back to a built-in model. To use a different local server again, restore its URL and model in settings.

The companion Magma source release includes the 262K cache implementation. Keep the source pair together. GPU runtime libraries and model weights remain separate downloads.

## What changed

- Keep all 262,144 positions for each of 13 global layers. The 39 sliding layers retain 4,096 entries each, enough for their 2,048-token attention span plus a 512-token batch written ahead. Only addresses wrap. A rewind that needs evicted rows triggers a fresh prefill.
- Apply rotary position encoding only to sliding layers in both prompt and decode paths. This follows [Muse's layer pattern](https://github.com/ggml-org/llama.cpp/blob/master/src/models/muse-glimmer.cpp) and [llama.cpp's per-layer rotation settings](https://github.com/ggml-org/llama.cpp/blob/master/src/llama-model.cpp).
- Specialize the attention loop for 128-wide heads and test it against the generic kernel. The original reductions and precision are preserved.
- On RDNA 3, when the current input exceeds 512 tokens, compute attention scores in independent blocks of 128 positions. The next GPU operation combines the values using the original floating-point summation order for each output. At 262K the extra scratch space is about 32 MiB, reused across layers. The launch size grows with the current sequence length.
- Filter a superset of possible temperature candidates on the GPU. Restore vocabulary order, reapply the original threshold on the CPU and keep the same sampler and random seed. For large candidate sets, biases, penalties and top-k, the full CPU path remains available.
- Decode buffered responses once when there are no custom stop strings. As before, the service holds structured replies for parsing before sending the content. The engine's decode rate measures generated tokens including reasoning. It does not measure time to first visible text.
- Jarvis checks the live engine and model before using the dedicated entry. It reserves room for instructions and the response within the combined 262,144-token budget. Oversized requests get an explicit error.

## Reproducing the checks

- `npm run test:magma` checks model identity, unavailable services and chat history capacity.
- `python -IBu qa/magma-cache.py --gpu` checks CPU cache rules, sampling and GPU attention at several positions including 262,143.
- `python -IBu qa/magma-muse.py --parity --probe --out results.json` loads the actual model. Use `--root` for another Magma location. The probe forces known tokens through batches to check numerical equivalence. Its rate is excluded from generation measurements.
- `python -IBu qa/magma-muse.py --root PATH --baseline --out baseline.json` runs the original unpatched build with 8,192 positions for comparison. A failed answer check makes the script return a nonzero exit code.
- With the Magma service ready, `node qa/magma-chat.js` uses an isolated Jarvis data directory, checks overflow rejection and sends two synthetic chat turns. For one model load, append `--serve` to the standalone benchmark and run the chat test from a second terminal. The QA server ends after ten minutes or when a sibling file named `results.stop` appears.
- Add `--speed` to the chat check for three independent 256-token HTTP requests. Add `--long` for three-key retrieval over 1,200 generated records.
- To compare attention implementations, run `python -IBu qa/magma-muse.py --serve --compare-chat --out comparison.json`, then `node qa/magma-chat.js --speed --long` in a second terminal once ready. After the chat checks finish, create `comparison.stop` next to the JSON file or let the QA server time out. The runner replays the same synthetic parcel prompt including its tools with a fixed seed and fresh caches. The input stays in memory. Only timings, counts, answer checks and token digests are recorded.

## Measured on the RX 7900 XTX

All rates below are single-stream output tokens per second. Prompt processing and model loading are excluded.

### Attention update

| Workload | Earlier | Current |
| --- | ---: | ---: |
| Same 5,645-token Jarvis request, seed 2026, fresh cache | 33.02 | 39.95 |
| Jarvis first message with all 37 tools | 32.85 | 39.64 |
| Jarvis follow-up, 5,672 input tokens | 33.24 | 40.13 |
| Archive recall, 4,520 input tokens | 33.71 | 40.40 |
| Three-key retrieval, 14,684 input tokens | 28.34 | 39.24 |
| Short standalone HTTP request, median of three | 42.40 | 42.15 |
| Short greedy benchmark, median of three | 43.30 | 43.49 |

The 58-token standalone test does much less attention work per generated token than the tool-enabled request. Replaying the actual Jarvis prompt inside Magma reproduced the slowdown. The new kernel increased decode speed by 21% on that prompt. Both runs produced the same 57 tokens, and all 14 shared regression cases matched the earlier token digests. The longer retrieval test still found all three codes in order. The current engine allocated 20.656 GiB at 262,144 capacity. See [the controlled replay and engine measurements](magma-attention-results.json).

On a fresh prompt the 57-token replay took 13.28 seconds before and 13.42 seconds after. The time spent reading the prompt varied enough to offset the faster generation in that run. On the live second turn Jarvis reused 5,646 of 5,672 input tokens. The shorter prompt and longer retrieval checks used the same settings as the earlier tests. Live temperature-based replies can vary in length.

Five paired projection kernels and several weight loading and unrolling variants were benchmarked separately. None delivered a consistent gain large enough across the tested operations to justify changing the weight path. The 53-token/s target remains unmet.

### Earlier sampling and context update

| Workload | Result |
| --- | ---: |
| Original Magma, 8,192 context, greedy median | 44.14 |
| Original Magma, 8,192 context, temperature 0.7 | 19.17 |
| Corrected Magma, 262,144 context, greedy median | 43.30 |
| Corrected Magma, old sampler at temperature 0.7 | 18.58 |
| Corrected Magma, new sampler, same seed and prompt | 43.00 |
| Corrected Magma via HTTP, temperature 0.7, median of 42.40, 42.05 and 42.60 | 42.40 |
| Jarvis with tools, 5,645 and 5,672 input tokens | 32.85 and 33.24 |
| Three-key retrieval, 14,684 input tokens | 28.34 |

The corrected build processed the 714-token prompt at 738.27 input tokens/s (median). It reserved 20.625 GiB of GPU allocations, including 3.402 GiB for FP16 attention history. The original cache design would require 13 GiB just for that history at 262,144 positions. Windows reported about 22.79 GiB of dedicated GPU memory in use across all processes during one server sample.

The earlier engine failed both archive questions and the inventory question. The corrected engine passed all three along with arithmetic and JSON extraction. The two archive outputs matched linear buffers token for token. Both 96-token sampling checks matched the original CPU sampler on the corrected engine. See the [engine results](magma-results.json) for the raw measurements and token digests.

The separate long-document check retrieved all three codes in order. Its 14,684-token prompt took about 46 seconds to process and the model generated 336 tokens including reasoning. Two independent Jarvis two-turn recall tests passed. A synthetic tool request returned the expected function and part number. No external tool was executed.

These checks cover a small sample of tasks. The last position was tested at kernel level. A full 262,144-token document was not processed.

The 53-token/s target remains open. Each step reads about 16.56 GB of active model weights. At 53 steps/s that is about 878 GB/s before attention and other overhead, close to the engine's previously measured raw 891.7–899.6 GB/s read rate. Checking known continuations in batches changed logits on the test inputs. The speculative path remains disabled. Its forced verification rate is excluded from these results.

## Release smoke test

With the local service already loaded, run `node qa/magma-tasks.js` to check arithmetic, code tracing, strict JSON, file reading and an exact edit. The harness creates a temporary project and only approves project reads and the requested sample edit. It checks both files and cleans up afterwards.
