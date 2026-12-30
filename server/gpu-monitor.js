import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Windows exposes one counter per process/engine. The busiest engine measures
// this process's utilization, independently of the device-wide VRAM reading.
export class GpuMonitor {
  sample() {
    if (process.platform !== 'win32') return null;
    if (!this.child && Date.now() >= (this.retryAfter || 0)) this.start();
    return Date.now() - this.updatedAt < 5000 ? this.percent : null;
  }

  start() {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "Get-Counter -Counter '\\GPU Engine(*)\\Utilization Percentage' -Continuous -SampleInterval 1 | ForEach-Object {",
      '  if (-not (Get-Process -Id ' + process.pid + ' -ErrorAction SilentlyContinue)) { exit }',
      "  $samples = $_.CounterSamples.Where({$_.InstanceName -like 'pid_" + process.pid + "_*'})",
      "  $peak = ($samples | Measure-Object -Property CookedValue -Maximum).Maximum",
      "  if ($null -ne $peak) { [Console]::WriteLine([int][Math]::Round($peak)) }",
      '}'
    ].join('\n');
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore']
    });
    this.child = child;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (/^\d+$/.test(line)) {
        this.updatedAt = Date.now();
        this.percent = Math.min(100, Number(line));
      }
    });
    const cleanup = () => {
      lines.close();
      if (this.child === child) {
        this.child = null;
        this.retryAfter = Date.now() + 30000;
      }
    };
    child.on('error', cleanup);
    child.on('close', cleanup);
  }

  stop() {
    this.child?.kill();
    this.child = null;
    this.updatedAt = 0;
  }
}
