# Give a Jarvis demo

Show the real interface with a fictional launch project. The gold globe, menus, settings, tabs and chat renderer come from the app. The sample data supplies replies, hardware readings, account states, tools and history. This is a UI walkthrough. Use the [paired benchmark](../qa/benchmark-50.md) to measure actual model runs.

## Start a tour

Use Node.js 24 and an installed Chrome or Edge browser. From the repository root, run `npm ci` once. If neither browser is present, install Playwright Chromium using `npx playwright install chromium`. Then choose a command.

| Command | Opens |
| --- | --- |
| `npm run demo -- --short` | Seven chapters for a short portfolio recording |
| `npm run demo` | All 29 chapters with a chapter picker |
| `npm run demo:check` | A headless playback and isolation check |

Allow the next chapter to load after each selection. **F8** advances, **F7** goes back and **F9** toggles a narration prompt. You can also use the Sample menu in the upper corner. The final chapter loops to Home. The script is available in the terminal and in [scenes.js](scenes.js). Close the tab to quit. If you explore a different screen, press F8 to return to the script.

No model, WhatsApp link, GPU, account or microphone is required. Playwright starts a temporary profile. Requests for known assets and sample reads are handled in memory without a listening server. Browser writes, external navigation from the app, device capture and WebSockets are blocked. The desktop browser panel shows its empty state. Picking a real file could still expose its name or contents to the page or recording. Keep the demo on the supplied examples.

## Rehearse the story

1. **Start at Home.** Introduce Jarvis as a local-first desktop assistant. Say that the walkthrough uses fictional data. Open More options to locate the model, memory and context readings.
2. **Choose where to run.** Point to the model store, the separate Magma option, the picker and optional providers. Explain how answer settings, attachments, slash commands and tool permissions affect a chat.
3. **Work through the launch.** Compare the $210 printing overrun with $50 in hosting savings. Open the code review, explain why zero must remain a valid quantity, then show the release note. These are prepared conversations. Avoid presenting the diff as a live file edit.
4. **Explore automation.** Show the release editor, browser sidebar, plugin list, desktop controls and paused schedule. Open Agent Hub for memory, reusable skills, MCP, read-only subagents, execution settings and messaging gateways.
5. **Show consent.** Launch team is enabled and Social club is excluded. Review the fictional request. Stop on the editable task. In the real app, an outgoing message requires separate confirmation. The WhatsApp connector is unofficial. Never display a real pairing code.
6. **Close with evidence.** Review device access, Hermes import and export controls. Use the benchmark report for the number of paired successes, timing and unresolved cases. The suite exercises code and files. Separate integration tests cover other features.

## Record with optional Skydive guidance

Record just the tour window in your preferred recorder. Close private windows, turn off notifications and use a clean desktop before allowing any tool to see the screen. Avoid recording pairing codes, email addresses or real chat history. A short recording at 1920 × 1080 is usually readable if the browser is maximized.

Skydive can help advance the tour. On Windows, complete its setup first and use the displayed shortcut, normally **Ctrl + Shift + Space**. In voice mode, Skydive sees the screen and hears the microphone. See the [official Skydive guide](https://learn.chatgpt.com/docs/features/skydive). A separate recorder saves the video. Keyboard-only playback works without Skydive.

Suggested direction for Skydive

> Work only in the Jarvis sample tour. When I say “next”, press F8 once and wait. When I say “back”, press F7 once. When I say “script”, press F9 once. Do not type, send, run, pair, authorize or open other windows. Stop if the tour is no longer visible.

For a personal voice-over, record your own narration separately. Leave “Sample” visible. Explain the problem, the choice of model, the review boundary and one limitation you measured. These are more useful to a reviewer than an unsupported ranking.
