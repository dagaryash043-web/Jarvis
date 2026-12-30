"""Measure Muse on one GPU with the same prompt, weights and precision. No external services."""
import argparse
import os
import hashlib
import json
import sys
import time
from array import array
from pathlib import Path
from statistics import median

p = argparse.ArgumentParser()
p.add_argument("--root", type=Path, default=Path(os.getenv("JARVIS_MAGMA_ROOT", Path(__file__).resolve().parents[2] / "Magma")))
p.add_argument("--model", type=Path)
p.add_argument("--reference", action="store_true", help="Use full unwrapped buffers with 8192 context for parity testing")
p.add_argument("--baseline", action="store_true", help="Benchmark unpatched Magma at 8192 with its original sampler")
p.add_argument("--probe", action="store_true", help="Compare batched candidate verification with single-token logits")
p.add_argument("--parity", action="store_true", help="Check a second seed and compare long inputs to linear KV buffers")
p.add_argument("--out", type=Path)
p.add_argument("--serve", action="store_true")
p.add_argument("--compare-chat", action="store_true", help="After --serve replay the synthetic parcel prompt with both attention kernels")
p.add_argument("--port", type=int, default=3218)
args = p.parse_args()
if args.compare_chat and (not args.serve or args.baseline or args.reference):
    p.error("--compare-chat requires --serve with the optimized 262K engine")
sys.path.insert(0, str(args.root.resolve()))
from magma.engine import MagmaEngine
from magma.tools import extract_reasoning_and_content
from magma.sampler import SamplingParams

model = args.model or next((Path.home()/"Models").glob("Muse-Glimmer-1.5-30B*/*Q4_K_M.gguf"))
ctx = 8192 if args.reference or args.baseline else 262144
if args.baseline and args.serve:
    p.error("Use --serve with the patched engine")
print("Loading", model.name, ctx, "baseline" if args.baseline else "reference" if args.reference else "ring", flush=True)
t0 = time.perf_counter()
class ProgressEngine(MagmaEngine):
    def _upload(self, gg, name):
        if name.endswith('.attn_norm.weight') and int(name.split('.')[1]) % 10 == 0:
            print(name, round(self.rt.allocated_bytes / 2**30,2), "GiB allocated",flush=True)
        return super()._upload(gg, name)
eng = ProgressEngine(model, max_ctx=ctx, prefill_chunk=512,
                     **({} if args.baseline else dict(compact_swa=not args.reference)))
try:
    assert eng.max_ctx == ctx and eng.cfg.arch == "muse-glimmer" and eng.use_blas
    assert sum(lw.is_swa for lw in eng.layers) == 39
    kv = sum(lw.k_cache.nbytes+lw.v_cache.nbytes for lw in eng.layers)
    assert kv == (52*ctx if args.reference or args.baseline else 13*ctx+39*4096)*1024
    results = dict(model=model.name, context=eng.max_ctx, gpu=eng.rt.device_name,
                   weightBytes=eng.weight_bytes_per_token, freeGiB=round(eng.rt.vram_info()[0]/2**30,3),
                   loadSec=round(time.perf_counter()-t0,2), kvGiB=kv/2**30,
                   totalGiB=round(eng.rt.allocated_bytes/2**30,3), runs=[])
    print(json.dumps(results), flush=True)
    tok = eng.tokenizer
    def prompt(question):
        return tok.encode(tok.format_chat([dict(role='system', content="You are a concise, helpful assistant."),
                                           dict(role='user', content=question)], reasoning_effort="low"))
    def run(name, ids, limit, cached=False, check=None, sampling=None):
        start = time.perf_counter()
        out = list(eng.generate_tokens(ids, max_new_tokens=limit, use_cache=cached, sampling=sampling))
        duration = time.perf_counter()-start
        stats = eng.last_stats
        text = tok.decode(out, skip_special=False)
        _, answer = extract_reasoning_and_content(text, arch=eng.cfg.arch)
        row = dict(name=name, prompt=len(ids), generated=len(out), seconds=round(duration,3),
                   reused=stats["prefix_reused"], prefill=stats["prompt_tok_per_sec"],
                   decode=stats["gen_tok_per_sec"], answerChars=len(answer),
                   tokenDigest=hashlib.sha256(array("I",out).tobytes()).hexdigest())
        if check is not None:
            row['passed'] = check(answer)
        print(json.dumps(row), flush=True)
        results["runs"].append(row)
        if args.out:
            args.out.write_text(json.dumps(results,indent=2),encoding="utf-8")
        return row
    short = prompt("Explain in detail why memory bandwidth limits LLM token generation on GPUs, and how Mixture-of-Experts and speculative decoding help.")
    long = prompt("Summarize the following note in 2 sentences:\n" + ("AMD RDNA3 GPUs execute Wave32 instructions with 96 MiB Infinity Cache and 960 GB/s GDDR6 memory bandwidth. " * 24))
    run("warm",short,16)
    run("warm-long",long,8)
    for i in range(3):
        run(f"decode-{i}",short,160)
        run(f"prefill-{i}",long,32)
    print("Median decode",median(r["decode"] for r in results["runs"] if r["name"].startswith("decode-")),
          "median long prefill",median(r["prefill"] for r in results["runs"] if r["name"].startswith("prefill-")),flush=True)
    sp = SamplingParams(temperature=0.7, seed=1100)
    eng.compact_sampling=False
    old = run("sample-reference",short,96,sampling=sp)
    if not args.baseline:
        eng.compact_sampling=True
        new = run("sample-compact",short,96,sampling=sp)
        assert old["tokenDigest"] == new["tokenDigest"], "Sampler changed seeded output"
        if args.parity:
            sp2 = SamplingParams(temperature=0.7, seed=2718, top_p=0.95)
            eng.compact_sampling=False
            old2 = run("nucleus-reference",long,96,sampling=sp2)
            eng.compact_sampling=True
            new2 = run("nucleus-compact",long,96,sampling=sp2)
            assert old2["tokenDigest"] == new2["tokenDigest"], "Nucleus sampling changed"
    run("arithmetic",prompt("A box contains 23 bundles of 17 cards. 48 cards are sold. How many remain? Give only the number."),768,check=lambda x:x.strip()=="343")
    run("structured",prompt('Read this invoice. Amount 450, paid 175. Return only a JSON object with the key "due" and the numeric balance.'),768,
        check=lambda x: x.replace(" ","").strip()=='{"due":275}')
    question = "The archive number is QV71982. " + ("An ordinary record about inventory. " * 740) + "\nWhat was the archive number at the beginning? Answer with only that code."
    ids = prompt(question)
    assert 4096 < len(ids) < 7400, len(ids)
    archived = run("beyond-ring",ids,512,check=lambda x:"QV71982" in x)
    changed = prompt(question.replace("QV71982","NK50163"))
    rewound = run("rewound",changed,512,True,check=lambda x:"NK50163" in x and "QV71982" not in x)
    if args.parity:
        assert not args.baseline and not args.reference and eng.swa_ctx == 4096
        assert rewound["reused"] == 0
        def reset_graph():
            eng.rt.sync()
            eng.reset_cache()
            if eng._decode_graph:
                eng.rt.destroy_graph(eng._decode_graph)
                eng._decode_graph = None
        reset_graph()
        # A linear 8192-row cache suffices to hold the test input plus the
        # complete reply without any wrap. Keep all 13 global layers intact.
        buffers = []
        try:
            for layer in eng.layers:
                if not layer.is_swa:
                    continue
                for name in ("k_cache","v_cache"):
                    old_buffer = getattr(layer, name)
                    fresh = eng.rt.alloc(old_buffer.nbytes * 2)
                    buffers.append((layer,name,old_buffer,fresh))
                    setattr(layer, name, fresh)
            eng.swa_ctx = 8192
            for name, prompt_ids, expected in (("linear",ids,archived),("linear-changed",changed,rewound)):
                row = run(name,prompt_ids,512,False)
                assert row["tokenDigest"] == expected["tokenDigest"], "KV wrap changed generated tokens"
        finally:
            reset_graph()
            eng.swa_ctx = 4096
            for layer,name,old_buffer,fresh in buffers:
                setattr(layer,name,old_buffer)
                fresh.free()
    if args.probe:
        # Re-run the second input from scratch. The 8192 baseline can reuse
        # its prefix even after the ring has overwritten those positions.
        run("cold-rewind", changed,512,False,check=lambda x:"NK50163" in x and "QV71982" not in x)
        inventory = "\n".join(f"Item {j} in bin {(j*41)%137}, shelf {j%7}." for j in range(380))
        lookup = prompt('Note the handover code is BLUE93.\n'+inventory+'\nWhat is the handover code? Return only the code.')
        assert len(lookup) > 4096
        run("inventory",lookup,1024,False,check=lambda x:"BLUE93" in x)
        # Replay a fixed sequence as a best case for multi-token verification.
        # These are teacher-forced comparisons, never counted as generation.
        eng.reset_cache()
        sequence = [eng.prefill_batch(short, 0)]
        ref = []
        for i in range(64):
            sequence.append(eng.decode_step(sequence[-1], len(short)+i))
            ref.append(hashlib.sha256(eng.d_logits.copy_to_host_bytes()).digest())
        probes = results["probes"] = []
        for width in (2, 4, 8, 16):
            eng.reset_cache()
            eng.prefill_batch(short, 0)
            matched = identical = 0
            elapsed = 0
            for i in range(0,64,width):
                start = time.perf_counter()
                last = eng.prefill_batch(sequence[i:i+width], len(short)+i)
                elapsed += time.perf_counter()-start
                matched += last == sequence[i+width]
                identical += hashlib.sha256(eng.d_logits.copy_to_host_bytes()).digest() == ref[i+width-1]
                for j in range(width-1):
                    start = time.perf_counter()
                    eng._launch_lm_head_and_finalize(eng.d_x.view(j*eng.cfg.n_embd*4))
                    candidate = eng._sample_from_gpu(None,[],None)
                    elapsed += time.perf_counter()-start
                    matched += candidate == sequence[i+j+1]
                    identical += hashlib.sha256(eng.d_logits.copy_to_host_bytes()).digest() == ref[i+j]
            probes.append(dict(width=width, rows=64, sameArgmax=matched, sameLogits=identical,
                               verificationRowsPerSec=round(64/elapsed,2)))
            print(probes[-1],flush=True)
        if args.out:
            args.out.write_text(json.dumps(results,indent=2),encoding="utf-8")
    if args.serve:
        import threading
        from http.server import ThreadingHTTPServer
        from magma.server import make_handler
        eng.reset_cache()
        received = []
        handler = make_handler(eng,threading.Lock())
        if args.compare_chat:
            assert eng._tiled_attention
            # Capture only the synthetic request from qa/magma-chat.js, in memory.
            class ParcelCheck(handler):
                def _serve_completion(self, body, prompt, **kwargs):
                    messages = body.get('messages') or []
                    if (not received and kwargs.get('chat') and body.get('tools') and messages
                            and 'The parcel ID is LP4296.' in str(messages[-1].get('content'))):
                        received.append((prompt,body))
                        print("Captured parcel QA request",len(body["tools"]),"tools",flush=True)
                    return super()._serve_completion(body,prompt,**kwargs)
            handler = ParcelCheck
        with ThreadingHTTPServer(("127.0.0.1",args.port),handler) as server:
            print("Ready for local Jarvis verification",flush=True)
            server.timeout=1
            # QA server ends on a stop marker or after at most 10 minutes.
            deadline=time.monotonic()+600
            while time.monotonic() < deadline and not (args.out and args.out.with_suffix('.stop').exists()):
                server.handle_request()
        if args.compare_chat:
            assert len(received) == 1, "Send qa/magma-chat.js before stopping the benchmark"
            prompt_text, body = received.pop()
            ids = tok.encode(prompt_text)
            assert body["temperature"] == 0.7
            # Identical input, original sampler settings and freshly computed KV.
            for name, tiled in (("old",False),("tiled",True)):
                eng._tiled_attention = tiled
                run("parcel-"+name,ids,512,False,lambda x:x.strip()=="LP4296",
                    SamplingParams(temperature=body["temperature"],seed=2026))
            assert results["runs"][-2]["tokenDigest"] == results["runs"][-1]["tokenDigest"]
    if any(row.get("passed") is False for row in results['runs']):
        raise SystemExit("One or more answer checks failed")
finally:
    eng.close()
