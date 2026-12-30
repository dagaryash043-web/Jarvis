"""Explicit, local-only launcher for Jarvis's optional Magma backend."""
import argparse
from http.server import ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import sys
import threading

p = argparse.ArgumentParser(description=__doc__)
project = Path(__file__).resolve().parents[1]
sibling = project.parent / 'Magma'
if not (sibling / 'magma' / 'engine.py').is_file() and (project / 'release-candidates' / 'Magma' / 'magma' / 'engine.py').is_file():
    sibling = project / 'release-candidates' / 'Magma'
p.add_argument('--root', type=Path, default=Path(os.getenv('JARVIS_MAGMA_ROOT', sibling)))
p.add_argument('--model', type=Path, default=Path.home() / 'Models' / 'Muse-Glimmer-1.5-30B-Uncensored' / 'Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf')
p.add_argument('--check', action='store_true', help='Check dependencies and memory without loading the model')
args = p.parse_args()
root = args.root.resolve()
model = args.model.resolve()
if not model.is_file() or model.name != 'Muse-Glimmer-1.5-30B-Uncensored-Q4_K_M.gguf':
    p.error('Provide the original Muse-Glimmer-1.5-30B Q4_K_M file with --model')
if not (root / 'magma' / 'engine.py').is_file():
    p.error('Set --root to the directory containing the Magma package')
sys.path.insert(0, str(root))
from magma import engine
from magma.runtime import AmdRuntime
from magma.server import make_handler
from magma.gguf import GGUFFile
if not hasattr(engine, 'swa_capacity'):
    p.error('Use the Magma release with 262K sliding-cache support')
context = 262144
with GGUFFile(model) as gg:
    if (gg.metadata.get('general.architecture') != 'muse-glimmer' or
            gg.metadata.get('muse-glimmer.context_length', 0) < context or
            gg.metadata.get('muse-glimmer.attention.sliding_window') != 2048 or
            sum(gg.metadata.get('muse-glimmer.attention.sliding_window_pattern', [])) != 39):
        p.error('Expected a 262K Muse model with 39 local-attention layers')
# Bind before loading to avoid starting a second copy. Never expose the
# unauthenticated model server on a network interface.
try:
    server = ThreadingHTTPServer(('127.0.0.1', 3218), None)
except OSError as exc:
    p.error('Local port 3218 is unavailable. Check whether Magma is already running. ' + str(exc))
with server:
    runtime = AmdRuntime()
    loaded = None
    try:
        free_bytes, total_bytes = runtime.vram_info()
        # Windows HIP can report process-local free memory even when another
        # app is using the same GPU. Include the desktop's dedicated usage.
        if sys.platform == 'win32':
            try:
                command = r"(Get-Counter '\GPU Adapter Memory(*)\Dedicated Usage').CounterSamples | Measure-Object -Property CookedValue -Maximum | ForEach-Object { [long]$_.Maximum }"
                observed = subprocess.run(['powershell.exe','-NoProfile','-NonInteractive','-Command',command],
                    creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True, timeout=12, check=True)
                free_bytes = min(free_bytes, total_bytes - int(observed.stdout.strip()))
            except (OSError, ValueError, subprocess.SubprocessError):
                print('Windows GPU counters unavailable. Checking HIP memory only.', file=sys.stderr)
        free = free_bytes / 2**30
        print(f'{runtime.device_name}  {free:.2f} GiB available  {model.name}  {context:,} context', flush=True)
        if free < 21.5:
            p.error('Unload other GPU models first. Muse needs about 21 GiB plus headroom.')
        if args.check:
            print('Preflight passed. No weights loaded.')
            sys.exit(0)
        print('Loading Muse on the GPU...', flush=True)
        loaded = engine.MagmaEngine(model, max_ctx=context, runtime=runtime)
        if loaded.max_ctx != context or not loaded.use_blas or not loaded.use_hip_graph:
            p.error('Magma needs 262K capacity, rocBLAS and HIP graphs')
        server.RequestHandlerClass = make_handler(loaded, threading.Lock())
        print('Magma ready on 127.0.0.1:3218. Select Muse Glimmer · Magma 262K in Jarvis.', flush=True)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if loaded is not None:
            loaded.close()
        runtime.close()
