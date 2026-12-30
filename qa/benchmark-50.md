# Jarvis and Hermes on 50 tasks

Read the [29 December 2026 run report](results-50/README.md) for all 50 pairs, known limitations and proposed improvements.

The suite contains eight [multi-file tasks](hard-cases.js), eight [locked cases](final-cases.js), twenty [rematch tasks](rematch-cases.js) and fourteen [additional everyday tasks](fifty.js). The fixtures are fictional. Existing results for earlier sets do not establish a winner on this suite.

## Check the graders first

From the Jarvis checkout, use Node.js 24 and run `npm ci` followed by `npm run bench:check`. This creates separate temporary projects, grades each initial state, applies the reference answer and grades it again. All 50 initial states must fail and all 50 reference solutions must pass. This command needs neither model weights nor a Hermes account.

## Run the agents locally

Use Windows, a compatible GPU with room for the entire model, and the Hermes CLI. Place only the tested Muse Glimmer 1.5 30B Q4_K_M GGUF in a dedicated model directory. The expected file SHA-256 is `bcbd19bdb01bb5b6418ce3ccd7bb5b1125d31106527bbe70e122077e29ec4afb`. Stop other GPU model servers. Use a disposable test account or VM for untrusted model-generated code. Allow several hours for the paired run.

```powershell
$env:JARVIS_MODELS_DIRS = 'C:\Models\Benchmark'
npm run bench:50
npm run bench:score
```

Use `npm run bench:50 -- --hermes "C:\Tools\Hermes\hermes.exe"` for another CLI location. The default is `hermes.exe` from PATH. A short diagnostic can use `npm run bench:50 -- --only support-handoff --out trial.local.json`. A diagnostic is not eligible for a full score.

Both clients share a warmed local model using Jarvis's GGUF runtime. The runner alternates who starts, isolates the projects and uses a separate Hermes home. It records model, context, GPU layers and Hermes version. Each pair gets identical task instructions, available files, permitted commands and budgets. The default is 900 seconds and 100 model calls per attempt. Limits apply to this benchmark alone. Work time starts at the first model call. Startup time is recorded separately.

The runner saves `benchmark.local.json` after each attempt. The score command refuses partial pairs or incomplete sets. Compare completed tasks without run errors first. Inspect incorrect files, unintended changes and timeouts. Timing comparisons include only pairs where both agents succeeded. A valid output file and an agent reporting completion are separate observations.

### Recover an interrupted run

Keep the checkpoint private. Confirm the previous runner has stopped and use the same application revision, model file, task sources and settings. Resume into a new file so the original is retained.

```powershell
npm run bench:50 -- --resume benchmark.local.json --out resumed.local.json
npm run bench:score -- resumed.local.json
```

Recovery is restricted to the standard paired 50-task pass. The runner checks the model name, context, GPU layers, Hermes version, limits and exact task order. It cannot detect a change to the contents of a model or a task with an unchanged name. Confirm those separately. Both clients repeat an unscored warm-up in new temporary profiles. Previously recorded attempts, including failures, remain in the report. An interrupted attempt without a saved grade runs again. The report records the number of restored attempts and any forced changes of temporary Hermes profile.

Each result is saved by replacing the checkpoint with a complete new file. A partial gateway lock cannot invalidate a grade. If the previous helper still holds its lock after a bounded wait, the next launch uses a separate home. A warning at shutdown identifies any temporary directory retained for a busy helper.

Record the Jarvis revision, full CLI version, OS, GPU and driver, model hash and exact command when sharing scores. Inspect the raw report for local paths, outputs and logs before sharing. The suite is public and repeatable. Use additional unseen tasks to measure generalization.

## Share results without chat transcripts

Run `npm run bench:export -- benchmark.local.json .work/public-results` after a complete run. Choose a fresh output directory. The exporter writes a Markdown table and a small JSON file with fixed task names, counts, timings and restricted status labels. It rejects missing or duplicate attempts, invalid counts and inconsistent file verdicts. Review both files before sharing. Keep the original report private.

The primary success count follows the file grader and excludes runner errors. A separate count requires Jarvis to reach review or Hermes to finish. A terminal state alone cannot establish that the work is correct. Model time is an estimate from the shared adapter. Work time also includes tool waits between calls. Neither measurement includes UI rendering, model loading, CLI startup or teardown. Comparisons on these tasks do not establish performance on web, desktop, voice or messaging workflows.
