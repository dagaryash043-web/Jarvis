# Jarvis

Run a local model on Windows, give it a project folder and review the changes it proposes. Jarvis combines chat, a browser, scheduled tasks and a workspace for code and documents. You choose which tools can run and when they need approval.

**Source beta · MIT** — Start with the source checkout on Windows x64. The Windows installer is an optional local build. This repository contains no installer, account credentials, AI model weights or GPU runtime binaries.

**Try the interface without accounts.** After installing dependencies, run `npm run demo -- --short` for a seven-chapter sample or `npm run demo` for the [full guided tour](demo/README.md). The tour uses fictional conversations and simulated integrations.

![Jarvis home screen with the gold globe and sample projects](demo/home.jpg)

## Quick start

Install Git and Node.js 24 with npm. Use an interactive Windows session with Edge or Chrome for the desktop and browser tests. From a clean checkout run

```powershell
npm ci
npm start
```

Open **Settings → Model store**. Jarvis checks hardware, available memory and disk space and suggests a model. You can download a pinned Hugging Face GGUF or use a local file. Jarvis verifies catalog downloads against their size and SHA-256. **Optimize & load** estimates a context length and GPU layer count for that file and saves both. These settings can be adjusted in **Models**. Existing manually downloaded files are not automatically verified.

For Muse on AMD, the Windows package includes the optional Magma backend. Source users place **Magma** beside **Jarvis** or set `JARVIS_MAGMA_ROOT`. See [Magma setup](qa/magma.md). Cloud providers and external agents require your own accounts.

### Moving from Hermes

Open **Settings → Import Hermes** and choose a profile directory or individual Markdown files. Review the items and check the ones to import. Jarvis takes memory and preference entries from `MEMORY.md` and `USER.md`, and text instructions from `skills/**/SKILL.md`. Memory proposals need approval in Agent Hub. Imported skills start with `hermes-`. Existing skills are preserved. Review untrusted instructions before accepting them. The importer also recognizes simple numeric temperature, maximum tokens and reasoning effort settings in `config.yaml`. It does not migrate credentials, scripts, integrations or chat history.

### WhatsApp groups

**Settings → WhatsApp** uses an optional [unofficial Baileys connector](https://github.com/WhiskeySockets/Baileys). Linking may put your account at risk. Read [WhatsApp's guidance on unsupported apps](https://faq.whatsapp.com/1848531392146538) before deciding. Use only with the consent of the people involved.

1. Choose **Connect WhatsApp** on the desktop. On the phone, use **Linked devices → Link a device**. Keep the QR code private.
2. Enable specific groups. The session starts with none selected. The inbox displays new text only, marks possible tasks and retains at most 100 messages in memory. It does not backfill history. Keep the app running. Reconnect and reselect groups after a restart.
3. **Reply** opens an editable draft. **Draft locally** uses the selected GGUF or Magma without tools. **Write** can start a message in a selected group. Confirm each actual send in the desktop dialog, even when Jarvis auto-approval is enabled.
4. **Review task** lets you edit a request before starting a fresh chat with the selected model. GGUF and supported cloud models use the work runner. Magma and other local endpoints use regular tool-enabled chat. The handoff omits draft attachments and the Muse auto-approval key. Review private content, tool permissions and cloud sharing first. Incoming messages alone cannot launch tasks. Sending the result is a separate decision.
5. **Disconnect & forget** clears the local link and inbox. Check Linked devices on your phone and revoke any remaining link. Linked-device secrets use Electron secure storage. Chat tasks you started are separate saved conversations.

### Credential storage and upgrades

Use the desktop app with your OS keychain unlocked to save credentials. On first launch, Jarvis encrypts earlier cloud keys, account credentials, provider keys, MCP secrets, gateway tokens and web session keys in the selected data directory. It checks that each newly encrypted value can be decrypted before replacing the old file. The upgrade is per file. If a file cannot be migrated, reopen Jarvis with the original OS account and keychain. Avoid opening upgraded data with an older build.

Standalone Node mode (`npm run server`) has no desktop keychain. Use a separate empty `JARVIS_DATA_DIR` for local models without saved credentials. A server with no secure storage refuses new credential saves and cannot open protected credential files. Unsaved environment-based provider keys can still be used in a clean profile.

Only credential fields and credential files are encrypted. Treat profile metadata, chats, projects, tool output and backups as private. Previous backups may still contain plaintext. See [Security](SECURITY.md).

### Local benchmark

In [one 50-task run](qa/results-50/README.md) on an RX 7900 XTX, Jarvis and Hermes Agent v1.0.2 each completed 48 tasks. Jarvis was faster on 36 of 46 shared successes. Hermes completed two more coding tasks and Jarvis completed two more file tasks. Both used the same local Muse Glimmer model at 65,536 tokens. See the [individual results](qa/results-50/results.md) and [reproduction guide](qa/benchmark-50.md) for setup, timing boundaries and limitations.

The [follow-up report](qa/followup.md) covers six problem cases and includes instructions for three new tasks. It keeps those measurements separate from the original 50.

Use `npm test` to run the Node and Electron tests with temporary data. The Windows test environment also includes Python 3.14. See [contributing](CONTRIBUTING.md), [security and permissions](SECURITY.md), [third-party components](THIRD_PARTY.md) and [the MIT license](LICENSE).

Jarvis is a fast, local-first desktop AI assistant for Windows, macOS and Linux. It is an Electron shell around a small local Express server with a plain HTML/CSS/JavaScript interface. The interface is pure black (`#000000`) with gold accents, a live golden-globe orb, persistent chats, projects, plugins, local and cloud OpenAI-compatible models, and no frontend build step.

Use **Search chats** to find a title or message in saved chats and assistant conversations. Select a result to jump to the latest matching message, then use **Previous** and **Next** to move between matches. Selecting a project limits results to that project. Search runs locally and skips attachment contents, tool arguments and hidden instructions.

Use **+ → Chat excerpts** or type `/excerpts` followed by an optional search term in either chat mode. Choose messages across saved conversations, click **Review**, then attach the text in chronological order. The picker searches both chat modes unless you have a project selected in the main chat. It skips incomplete exchanges, protected messages and turns with files or tool activity. You can select up to 100 messages within the 80,000-character attachment limit.

Jarvis rechecks the selection before adding **Chat excerpts.txt** to your draft. If a message changed or disappeared, reopen the picker and select again. The file stays in your draft until you remove it or send the message. Sending shares the selected text with the chosen model, including a cloud model if selected.

With Muse or another local GGUF selected, type `/ask Why is the sky blue?` in either chat mode for a direct reply without tools, web access or approval prompts. The command applies to one turn. Jarvis keeps the exchange in the saved chat and omits it from prompts to other models. Simple requests for stories, poems and jokes also skip tools automatically. Ask explicitly for a file or search when you need one.

Use **Edit in new chat** below a question to copy the earlier conversation and put that question in the composer. Review the selected model, reattach files for the edited question and press **Send** when ready. Use **Branch here** below a reply to keep the transcript through that answer and try a different follow-up. Both actions create a separate saved chat in the same project or assistant. They leave the original alone and run no commands. Branches share links to existing downloads and do not inherit live browser sessions, active tasks or undo controls. Protected tool inputs stay out of editable drafts.

Unsent text and attachments stay with their conversation while Jarvis is open. Look for **Draft** in chat history and reopen that chat to continue. Drafts for a new, unsent conversation return when you start a new chat in the same project or with the same assistant. Closing or reloading Jarvis clears unsent drafts. Deleting a chat discards its draft.

If the selected GGUF model is loading or unloaded, Jarvis shows its status above the chat. **Choose model** opens the model picker. For a local server, Jarvis checks the models it lists. A listed model may still need to load on first use.

While Jarvis works, expand **Thinking** to see progress and tool actions. After the answer, expand the step count to review the actions. Requests for approval or additional input still appear directly.

## Install a locally built Windows package

Run **Jarvis-Setup-1.0.1.exe**. It installs Jarvis for the signed-in Windows user, without administrator rights, adds a desktop and a Start menu entry and opens Jarvis. Node.js isn't needed. The installer isn't signed yet, so Windows may show **Windows protected your PC**. Choose **More info → Run anyway** only if you built the file yourself or its SHA-256 matches the published one.

- **Where things are:** the program is in `%LOCALAPPDATA%\Programs`, and your chats, settings and downloaded models are in `%LOCALAPPDATA%\Jarvis\data`.
- **Update:** run a newer installer. It closes Jarvis first and keeps your data.
- **Remove:** use **Settings → Apps** in Windows. Your data folder stays until you delete it yourself.
- **Graphics cards:** the installed version uses Vulkan, which works with AMD, Nvidia and Intel cards. Running from source on an Nvidia card can also use CUDA.
- **Local models** need the free Microsoft Visual C++ runtime. If it's missing, the installer offers Microsoft's download, and **Settings → About → Check Jarvis** says so too.

An installed Jarvis and one started from source keep separate data. Only one of them runs at a time.

### Build the installer

Run `npm ci` at the project root and place the Magma source beside Jarvis first. The build downloads and verifies the Windows x64 Python 3.14.5 embeddable archive. For offline builds, set `JARVIS_PYTHON_ZIP` to a local copy of the same archive.

```powershell
npm --prefix installer ci --ignore-scripts
npm --prefix installer run build
node installer/test.mjs --unpacked
```

The build writes the installer and its SHA-256 to `installer/output`. It uploads nothing. Use `node installer/build.mjs --quick` for a larger installer with less compression or `node installer/build.mjs --folder` to build only the application folder.

The `--unpacked` test checks the packaged files and licenses, starts Jarvis with temporary data and checks the engine, browser and database. It leaves Windows shortcuts and installation records alone. Add `--model` to ask the first local model a test question.

For a full install, update and uninstall test, run `npm --prefix installer test` in a disposable Windows account or VM. This test changes the account's Start menu, desktop shortcuts and installation records.

## Start from source

Use Node.js 22.13.0 or later and npm. Dependencies install into this project. The browser tool and its integration test need an installed Edge, Chrome or Playwright Chromium browser.

```powershell
npm ci
npm start
```

`npm start` launches the Electron desktop app. The Electron main process starts the Express server on `127.0.0.1:3214` (falling back to a free port if `3214` is already taken without an explicit override) and opens one window pointed at it.

Useful variants:

```powershell
npm run server   # start only the local server at http://127.0.0.1:3214
npm test         # static audit + Playwright Electron end-to-end test
npm run test:muse # optional GPU test with local Muse Glimmer and synthetic data
npm run test:static
```

Environment variables:

| Variable | Purpose |
| --- | --- |
| `JARVIS_PORT` | Server port (default `3214`; `0` asks the OS for a free port). |
| `JARVIS_DATA_DIR` | Where settings, chats and secrets are stored (default `data/` next to the app). |
| `JARVIS_CODEX_BIN` | Optional absolute path to a native Codex CLI executable if automatic detection fails. |
| `JARVIS_DOWNLOADS_DIR` | Optional folder for chat exports and file downloads (defaults to the OS Downloads folder). |
| `JARVIS_WHISPER_BIN`, `JARVIS_WHISPER_MODEL` | Optional absolute paths to `whisper-cli` and a `ggml-*.bin` speech model. See [Voice](#voice). |
| `JARVIS_LLAMA_GPU` | GGUF models use GPU acceleration automatically. Set to `off`, `false` or `0` before starting Jarvis to force CPU inference. |

The default local model endpoint is `http://127.0.0.1:3215/v1`, an OpenAI-compatible server. Point Jarvis at any other compatible endpoint in **Settings → Providers**, with **Add your own provider** or the server address there. When the local endpoint cannot be reached, the chat shows the exact message:

`Local model is not running - start it or choose another model in Settings`

### Running in the background

The first time you close the window, Jarvis asks whether to keep running in the tray. Schedules, phone chats and work in progress continue there. Change the answer under **Settings → Notifications and background**, where you can also start Jarvis in the tray when you sign in and free the GPU after 10 idle minutes. A local model loads again when a schedule or phone chat needs it. Freeing it ends Auto-approve.

Jarvis notifies you when a hidden window needs your approval. Use the tray menu to open it, stop current work or quit. Quitting stops all work, and everything pauses while the PC sleeps.

## Local GGUF inference

Choose a GGUF in **Settings → Local models** or the model picker. Jarvis loads the selected file immediately and again on startup. It targets a 262,144-token context, capped at the model's trained context length. Jarvis prepares the context during preload and reuses the loaded model’s chat format. The runtime may round the allocation up for alignment. The GPU meter tooltip shows the context size.

Open **More options** (•••) beside Settings to see loading progress and the GPU memory reading from the model runtime. That reading can vary by process and driver. On Windows, the percentage tracks the busiest GPU engine used by the Jarvis inference process. It can fall to zero between replies while the model stays loaded. The meter also shows the speed during local generation. Hover over it or open **Local models** for GPU layers, time to first output token, response token count and generation speed. These timings start at the model prompt and exclude the initial load. Tool calls and approval waits are timed separately and excluded from the model speed.

Type `/gpu` in either chat for the selected local model's status, GPU layers, context usage, memory and last measured speed. Jarvis reads these values locally without starting a generation. You can also ask “How much context is left?” or “Are you using my GPU?” The report stays local if you switch to a cloud model.

**Context** shows token positions used during the current local model call. **Last context** shows how many were occupied at the end of the previous call across chats. Jarvis clears those positions and rebuilds context for each request. Expand **Context** under a local reply to see that reply’s own reading. For a task, the reading covers the latest work pass and excludes its internal review. A warning appears at 90% usage or when conversation text was shortened to fit. The original chat stays intact.

**Continue reply** or `/continue` extends the latest local text answer when it reaches **Max tokens**. Select the same model. Jarvis uses the saved text as the start of the answer and runs with tools disabled. Only the new text counts toward the new call’s output. Stopping or failing the continuation leaves the previous reply in place. This option excludes searches, tool actions and tasks. Use `/resume` for a paused task.

When a local file draft reaches the reply limit, Jarvis holds off on creating the file. For a draft without web search, choose **Continue reply**. Once the draft is complete, type `Save last answer as Report.docx` with your preferred filename to save a copy.

The model label beside each reply comes from the server's record for that turn. Hover over it to see the exact filename or model ID. Changing the model only affects future replies.

### Load and answer settings

**Settings → Models → On this PC** lists the GGUF files Jarvis found. **Settings** beside a model opens what LM Studio users know from its load window. Every value starts as **Automatic**, and each model keeps its own.

| Loading | Answers |
| --- | --- |
| Context length, GPU layers | Temperature, longest reply |
| Batch size, CPU threads | Top K, Top P, Min P |
| Flash attention, memory mapping, keep in memory | Repeat, presence and frequency penalty |
| Compressed context memory (experimental) | Seed, stop texts |

- An estimate shows how much graphics memory and RAM the choice needs. It reads only the start of the file and loads nothing.
- Answer settings apply from the next message. They count for your chats and tasks. Internal checks and summaries keep their own fixed settings.
- Load settings apply with **Load** or **Reload now**. If only the context changes and the whole model is on the graphics card, the weights stay in place and the change takes seconds.
- Jarvis’s own instructions and tools take about 8,000 tokens. Choose at least 16,384 for chats with tools.
- If Jarvis or the PC stops during a load with your settings, the next start uses the automatic ones until you press **Load again**.
- `/temp` and `/maxtokens` change the value of the model when it has its own, otherwise the general one.

The settings are stored in `data/model-settings.json`. RoPE scaling, keeping the context cache in RAM and the number of experts cannot be set, because the built-in engine has no supported setting for them.

### Local calculations

Use `/calc` in either chat with any model selected. Each line runs locally and stays in the saved chat. Jarvis omits these inputs and results from later model prompts. Pending attachments stay in the composer. Try this as one message.

```text
/calc 15% off 200
percentage change from 80 to 100
24 GiB to GB
36 km/h to m/s
(120 + 40) / 8
```

The calculator supports decimal arithmetic, integer powers, percentages, and common units of length, weight, volume, time, speed, temperature and storage. Use uppercase B for bytes. An ≈ indicates a rounded conversion or percentage. Use “increase 200 by 10%” for a relative increase. In an arithmetic expression, `10%` means 0.1.

Local GGUF chats also recognize standalone calculations without the slash command. The **Calculator** plugin lets models request calculations as part of a larger task under your tool permissions. Model-requested results go back to the requesting model. Turn off Calculator in Plugins to disable those requests. The direct `/calc` command works independently.

### World clock and meeting times

Use **/time** in either chat with any model selected. Jarvis reads the clock and time zone data on this computer. These commands stay local, leave pending attachments in place and do not need a running model.

- **/time Delhi, London, New York** compares the current dates, times and UTC offsets. You can also ask “What time is it in Tokyo?”
- **/time 9 am London to Delhi tomorrow** converts a meeting. The date belongs to the first city. Without a date, Jarvis uses today in that city. For a specific date, try **/time 9 am London to Delhi on 2027-07-12**.
- Immediately ask “What about Tokyo?” after a conversion to see the same instant there. After a current clock reading, this follow-up checks the current time again. Ask “What about tomorrow?” after a conversion to keep the first city’s meeting time and recalculate the other clocks for tomorrow.
- Choose **Set reminder** under a future conversion to open the editor with the time filled in. You can also reply “Remind me then to call” for the most recent conversion. This uses your normal schedule permissions. Check the first run before approving.

Use a supported city name or a time zone such as `America/New_York`. Jarvis asks for a clearer location for abbreviations such as IST. Models can also request time conversions through the Calculator plugin under your current permissions.

## Message box controls

Both chat modes share the model, plugin preferences and tool permissions. Select **+** in either chat for model, file, plugin and code folder controls. The model button lists GGUF models, configured cloud connections and connected accounts. Choose **Browse server models** to see models from the endpoint in Settings. **Plugins** opens searchable switches for built-in tools and the plugin catalog. Completed connected app actions appear with their replies. Enabled apps are listed on the Plugins screen. The microphone records a message once speech recognition is set up. Until then it shows how to start system voice typing. On Windows, press Windows + H.

- **Ask first** is the default. It opens the **Ask each step** policy. Review the requested tool and its inputs, then allow it once or deny it. Closing the dialog, stopping generation or waiting ten minutes (two for desktop steps and the Codex agent) leaves the request unapproved. **Allow for this chat** stops the question for one harmless tool, or for edits in the connected folder, until you change the model, folder or permissions, or restart Jarvis. Select **Ask again** in the permission menu to end it.
- **Auto-approve** appears when local Muse Glimmer is loaded. Open the permission menu in either chat, choose **Auto-approve** and confirm once. The orange indicator means new messages and chat tool commands in both chat modes can use enabled tools without asking. Choose **Ask each step** to turn it off. Switching models or restarting also ends automatic approval.
- **Web only** permits enabled web searches and page reads without a prompt. All other tools stay blocked.
- **Chat only** blocks built-in tools. Messages still go to the selected model.

These permissions apply to model tool calls and direct tool commands such as `/search`, `/fetch` and `/computer`. A model's ability to request tools depends on its adapter and training. Preferences other than auto-approval persist across restarts. Restart Jarvis after updating the server.

**Before enabling Auto-approve**, turn off tools you do not trust in Plugins. Muse can edit selected files, use the mouse and keyboard, submit forms, send information via linked accounts, spend cloud allowance and create schedules that keep running after you leave this mode. Review or pause them in Schedules. You select a code folder and decide whether to trust programs in a separate desktop prompt. Manual Desktop, Schedules and Connected apps panels keep their own review prompts.

Jarvis sets no fixed number of tool calls per reply. Use **Stop** to interrupt a long task. Actions already completed stay in effect. Approval settings, token budgets, timeouts and provider limits still apply.

### While Jarvis works

Press **Enter** during a reply to queue a message. It is sent when the reply ends normally, otherwise choose **Send now**. During `/work`, **Send as update** passes it to the running task. **Ctrl+K** searches chats, commands, models and settings. A chat's menu pins it or exports it as Markdown, which names attachments without their text.

Jarvis notifies you when long work ends or needs an approval while its window is in the background, and keeps the PC awake meanwhile. Both can be turned off in **Settings → Notifications and background**. `/folder` lists recent code folders.

Follow-up messages in the same chat continue where the last reply ended, so a local model does not read the whole chat again. See [the speed measurements](qa/speed.md).

### Project rules, past chats and commands

Jarvis follows `AGENTS.override.md`, `AGENTS.md` or `CLAUDE.md` in the connected folder. The text goes to the selected model, and the Folder panel says which file is used. These rules never grant permissions. Ask about earlier chats and Jarvis can search them. Switch this off under **Plugins → Past chats**. The search in the sidebar finds words in any order.

Type `@` to add files from the connected code folder or the workspace. Jarvis reads them when you send, after the usual question.

Type `/diff` to see the uncommitted changes in the code folder, or `/diff main` to compare with a branch or commit. `/review` lets the selected model look for mistakes in them without changing files. Add a branch or a focus, such as `/review main security`.

Tasks with `/work`, `/research`, `/doc` and `/code` also run with connected cloud models. Jarvis asks before the first one, shows requests, tokens and known cost, and pauses after 60 requests or about 2 dollars.

Type `/skill-name` to use a saved skill, `/plan` to get steps before anything starts, and `/compact` to condense a long chat.

### Voice

Speech recognition runs on this PC with [whisper.cpp](https://github.com/ggml-org/whisper.cpp). It is not included with Jarvis.

1. Download a whisper.cpp release for your system and a `ggml-*.bin` model. The base model is about 150 MB. Larger models are slower and more accurate.
2. Put `whisper-cli`, the library files beside it and the model in `data/voice/`. **Settings → Appearance** shows the exact folder and whether Jarvis found them.
3. Select the microphone, speak and select it again. Check the text in the message box, then send it. A recording can last up to ten minutes.

Choose **Read aloud** under a reply to hear it, or set when Jarvis reads replies by itself in the same settings. It uses only voices installed on this PC. Recordings are deleted after recognition.

### Long chats

When a chat no longer fits the model, the same model condenses the older messages. The newest ones stay word for word. A note under the reply says when this happened. The saved chat never changes, and you can still read and search all of it. A summary can lose detail, so repeat an important figure if an answer looks wrong. Summaries stay with one chat and one model and are removed with the chat.

### Agent Hub

Open **More options → Agent Hub** or enter a shortcut in chat. Tasks use the selected model unless you choose another route.

| Shortcut | What you can do |
| --- | --- |
| `/memory` | Review proposals, save preferences and remove memories. Enabled memory can add saved entries to prompts sent to the selected model. |
| `/skills` | Manage reusable instructions and review drafts. The model can request a skill using its name or slug. |
| `/learn` | Draft a skill from the last task in this chat. |
| `/mcp` | Connect a local process or HTTP server and review its available tools. Only configure trusted servers. Saving or testing a local server can start its program. |
| `/tasks` | Choose models, read-only tools, parallel objectives, follow-up stages and a timeout. A task can also change a copy of your code folder. Inspect results and resume interrupted work. |
| `/background <objective>` | Start a text-only task on the current model and keep chatting. Open the background indicator or `/tasks` for results. |
| `/gateways` | Pair messaging accounts for text replies. Send text, photos, documents and voice messages. You can turn on tools for a gateway and approve each step from that chat. Gateway conversations never get desktop control, saved memories or skills. |
| `/sandbox` | See and stop background programs, or run a program in a temporary folder. Local programs can access your files and network. Choose **Docker container only** to require a container. Auto asks before falling back to a local program. The network switches apply to Docker. |
| `/devices` | [Connect your phone](#connect-your-phone) or another browser, create a token and revoke access. Access from other devices is off by default. Treat a paired device or token as full access to Jarvis. |

The text API accepts a JSON message at `POST /api/cli/chat`. Include the returned `chatId` in later messages to continue the conversation. Use the Devices panel to issue a Bearer token for a remote client. Remote clients need the same switch and connection as [your phone](#connect-your-phone). The browser cache contains static assets only. Chat and tools need a running server.

Keep the entire data directory private. It includes the Agent Hub database, saved skills and JSON credential files under `secrets/`. Exclude these files from shared archives and version control.

### Connect your phone

On a phone, Jarvis uses the Windows layout with a narrow sidebar. Swipe right or tap the sidebar toggle below the Jarvis logo to see recent chats, projects and assistants. Swipe left to collapse it. From the chat, swipe left or tap the three dots at the bottom of the sidebar to open More options. This is where you can check GPU usage when available, choose a model and open tools. Tap outside the menu to dismiss it.

Tap the model name beside **+** in either message box to choose a model without clearing your draft. The choice applies to both chats on the connected PC. To use a local chat model, finish downloading its GGUF file on the PC, then tap **Scan PC** and select the file marked **Load**. Check that loading succeeds before sending. The file stays on your PC. Selecting a different model can unload the one currently running.

Jarvis checks for new files at startup, on opening the picker and about once a minute while visible. The standard locations include Downloads, Models, Jarvis-managed models, LM Studio and local Hugging Face caches. Custom `JARVIS_MODELS_DIRS` folders replace the standard locations except for managed models. Use a standalone GGUF supported by llama.cpp. Discovery alone cannot guarantee architecture support or enough RAM and VRAM. Raw Safetensors and partial downloads cannot load through this picker.

Use Jarvis on this PC from the Android app (`android/build/jarvis.apk`, Android 11 or newer) or from a phone browser. Copy the file to the phone, open it and allow the installation. `node android/test/phone-test.mjs` checks the app on a simulated phone. The PC must be on with Jarvis running. [Tailscale](https://tailscale.com/download) carries the encrypted connection, so Jarvis stays closed to your home network and the internet.

1. Type `/devices` and turn on **Let my phone and other paired devices connect**. This works at once, without a restart.
2. Install Tailscale on the PC and the phone and sign in to both with the same account.
3. Copy the command from the panel, such as `tailscale serve --bg 3214`, and run it once in a terminal on the PC. Jarvis never runs it for you. The first time, Tailscale may show a link to turn on HTTPS.
4. Select **Check again**. The panel shows the address for your phone when Tailscale is ready.
5. Type the address in the app or open it in the phone browser. Select **New pairing code** on the PC and enter the code on the phone within ten minutes.

A paired phone can do everything you can do in Jarvis, including approving steps, so protect it with a screen lock. Pairing lasts 30 days. Select **Revoke** in `/devices` to remove one device, or turn the switch off to disconnect all of them at once, including replies that are still running. Only the PC itself can change the switch. To stop sharing through Tailscale too, run `tailscale serve reset`, which also removes anything else you serve with it.

If the panel says that Jarvis uses another port than 3214, a second copy is probably running. Close it and restart Jarvis before you run the command.

**Other ways to connect.** Use Tailscale as shown, not its Funnel or `--tcp` options. Funnel opens the pairing page to the internet. Jarvis treats a request as coming from this PC when it arrives on this PC, names `localhost` and has no forwarding headers such as `X-Forwarded-For`. A proxy or tunnel that hides those headers and replaces the host name with `localhost` therefore gives its visitors full access without pairing. If you use your own proxy, make it send `X-Forwarded-For` or keep the original host name. Starting Jarvis with `JARVIS_ALLOW_REMOTE=1` still works and overrides the switch.

### Files and voice messages from your phone

Paired chats in Telegram, Discord and Slack accept up to four files per message, each up to 8 MB. Signal and email are text-only.

- **Documents** are read on the PC and stay available for later questions in the same conversation.
- **Voice messages** need [speech recognition](#voice). The reply starts with what Jarvis heard.
- **Photos** go to the selected model if it can see. With a local GGUF, Jarvis reads text in the picture, or uses the [image helper](#pictures-with-a-local-model) if you chose one.

Jarvis loads files only from paired senders. If one file cannot be read, the reply says why and still covers the rest.

### Tools from your phone

1. Open `/gateways`, choose Telegram, Discord, Slack or Signal, select **Let paired chats use read-only tools** and save. This is off by default. Email has no tools.
2. Send a message from a paired chat, such as "Search for tomorrow's train strikes". Jarvis replies with the tool and its exact inputs.
3. Reply `allow` with the code shown to run that step once, or `deny`. A step expires after two minutes. After a denied or expired step, Jarvis answers that message without asking for more tools.

Paired chats can request web search, web page reads, workspace file lists and reads, calculations and time zones. In Telegram, Discord and Slack they can also have an existing workspace file sent to the chat. Select **Also create new files and schedules** to allow those two as well. The chat then shows the complete text or the exact time before you answer, and results of the schedule go back to that chat. Paired chats can never change existing files, run programs, use connected apps or control the desktop. Every step needs an answer in the chat, even with **Web only** or **Auto-approve** selected on the desktop. **Chat only** and switched-off plugins still block tools. Only the sender who asked can answer, in the same channel. Unpairing the sender or turning off the setting stops a waiting step.

File text and search results go to the messaging service and the selected model. In a shared channel, other members can see them. A local model stays busy while a step waits, so desktop replies wait too. Tools need a local GGUF model or a cloud model with tool support. Jarvis asks messaging apps not to load link previews in its replies.

### Dropped connections

Gateways reconnect on their own after a network drop, a service restart or the PC waking from sleep. Waits grow from about a second to a minute while a service stays down. A gateway that could not start, for example because the PC was offline, tries again with waits of up to 15 minutes. Discord sends messages it kept during a short drop. Other services decide for themselves what they send again.

Jarvis stops retrying when Discord or Slack rejects a token or a required setting is off. The gateway card shows what to fix. Save the gateway afterwards to connect again. After a rejected email sign-in, Jarvis waits 15 minutes between tries to avoid locking the mailbox.

### Local recall and workflow learning

**Recall earlier chats** looks for relevant exchanges with the same local GGUF in the current project. Ordinary chats without a project form their own group. The search skips tool results, private replies, attachments, sensitive phrases and assistant chats. It ranks word matches, related terms and recency. When you explicitly ask about an earlier chat and there is no clear match, the local model can choose one of up to 16 short excerpts or decline all of them. This can add a model call. Deleting a chat removes it from future searches. **Memory** also ranks saved facts by concept, including aliases such as “appointment” and “meeting”. Manually saved memories can still be included with a cloud model when the plugin is enabled.

**Learn successful workflows** recognizes sequences such as reading source, applying a patch and checking the result. The first success creates a candidate. Two successes create a versioned skill in the local Agent Hub database. The model can find and load a skill when the required tools are available. A failed step adds recovery guidance to a new revision. When failures reach the success count, Jarvis pauses that suggestion. The recorded procedure contains tool names, standard checks, recovery guidance and outcome counts. Filenames, arguments and chat contents are excluded. Learning does not train the model. Use **Review as skill** to make an independently editable copy, or **Forget** to remove the automatic version. Both local features start enabled and can be switched off in their respective panels. Background tasks participate only with a local GGUF and permission to load skills.

**Skill drafts.** After a task with several different steps, the model can write down a reusable way of working or suggest an improvement to a saved skill. This happens while Jarvis is idle, and you find the draft in `/skills`. Nothing is saved until you review it. An improvement shows the old and new text. Use `/learn` to ask for a draft yourself, or switch automatic drafts off in `/skills`. Tasks that mention passwords or keys are skipped. With a cloud model selected, the request, step names and result go to that model once more.

### Tasks that change code

1. Connect a project with `/folder`, open `/tasks` and enable **Let it edit a copy** under **Change code**.
2. Enter a check such as `npm test` if the task should test its work. You approve that exact command once in a desktop prompt. It can then run as often as needed with your account permissions.
3. When the task is done, choose **Review changes**. Jarvis brings the patch into the chat, where you check and apply it like any other edit.

The task works in a temporary copy, so your folder stays as it is until you apply the changes. Links, Git history and caches are not copied. Dependency folders such as `node_modules` are shared with the original. The copy is limited to 20,000 files and 300 MB. If your files changed in the meantime, the patch may not apply. A task that was interrupted does not resume.

### Parallel and resumable tasks

1. Open `/tasks`. For parallel work, enter one objective per line and enable **Run each line as a separate task**. A batch accepts up to 16 objectives with four workers. GGUF inference on a single loaded model runs serially. Independent HTTP providers can run concurrently.
2. Expand **Models, follow-up stages and restart**. Choose one model to pin it or select several eligible models. Automatic routing uses the task wording, model names and the current batch's assignments to favor coding, analysis or general models. A selected provider can receive task inputs and tool results. Other providers are never used as silent fallbacks. Your chat model stays unchanged.
3. Enter one follow-up stage per line. Each receives the preceding result, up to 20,000 characters. The task saves progress in SQLite after each completed stage. Each task has its own timeout. The optional turn budget includes the final answer. One turn gives a direct answer without tools.
4. Use **View events** to see checkpoints, attempts and errors. A transient failure can trigger one retry of the unfinished stage with a shorter response request or a different read-only approach. Retries and restarts can consume provider credits. Permission failures do not trigger automatic retries.
5. Interrupted jobs pause for manual resume unless you enable automatic resume. Cancelled tasks stay cancelled. The active stage can run again after an interruption. Completed stages are reused. Restore the original model before resuming if its identity has changed.

### Automatic planning and file delivery

In `/tasks`, select **Plan the steps automatically and check the result** to let the selected model propose intermediate steps. Use manual follow-ups separately. The plan and every completed stage appear under **View events**. If a read-only tool or file validation fails, Jarvis can ask the model for a revised step while keeping completed work and the same permission limits. Extra attempts can consume model usage. A compact single-file task groups intermediate work into one stage before final review.

Enter **New file to save** to authorize one specific new workspace file for that task. For example, `summary-{n}.md` numbers the outputs of a batch. Leave it empty for read-only tasks. Enable **Workspace files** and select **Read workspace file** if you need an existing source. Jarvis can reuse small, complete reads after checking that the source is unchanged. A changed or missing source stops publication. The output is staged, validated, saved without overwriting, and read back before a download link appears. File names and drafts can be part of the local task database.

Under **Models, follow-up stages and restart**, set **Check output fields** for exact JSON object keys or ordered CSV and TSV headers. Jarvis checks JSON, table structure and JavaScript or TypeScript syntax when applicable. These checks cannot prove factual accuracy or program correctness. Background tasks have no access to host commands, arbitrary directories or desktop input. Use `/work` for reviewed project edits.

### Verify a Windows action

In Desktop, list windows, choose one and optionally check **Read window text with OCR**. Enter **Expected visible text** to check an outcome on the next inspection. Jarvis combines Windows accessibility information with local text recognition on the selected window. The temporary image is discarded. OCR may be unavailable for offscreen or protected windows. Text in a visible window can be sensitive. For tool calls the selected model receives recognized text. An absent label is a failed check, never permission to repeat a write.

### Choosing how to work

Type `/abilities` in either message box to see examples for the tools currently enabled. Press the model name to change the model. The selection applies to both chat modes and persists after restart.

- **Local GGUF** keeps model inference on this PC. It can answer questions, work from attachments and call tools. For arithmetic, the current time and model identity, Jarvis can answer directly. Searches and approved website actions still use the Internet.
- **Codex agent** is optional. Install the native Codex CLI, sign in with `codex login` and restart Jarvis. The picker checks the connection and uses an available account model. Requests use your cloud allowance. The agent receives the current message, recent consecutive Codex turns in this chat, custom assistant instructions in Assistant mode, applicable attachments and permitted tool results. Selecting it starts a separate context from earlier local chats. Approving a screenshot for this agent transmits the whole desktop. Other cloud model connections may receive prior chat text.
- The agent runs in a temporary directory with a read-only thread. Jarvis disables the native shell, plugins, MCP integrations and built-in web search on that thread. The agent uses the tools you enable in Jarvis. Connected actions and image generation each use a separate request after approval.

### Work through a goal

In either chat, select **Muse Glimmer** or another local GGUF model with tool support. Open **Folder** first if the task needs a project. Select the permissions and tools you want. A task can use the same external services and paid tools as an ordinary chat, including while Auto-approve is on.

- Type `/work Run the project tests, correct the failure, then rerun them and report the result.` You can also attach a document with your request. Jarvis keeps the task in this chat.
- Try `/work Create a text file called alpha.txt and create a text file called beta.txt`. Expand the progress card to see **Requested actions**. Jarvis checks recognized steps against successful tool calls and shows which are still pending. Use `/resume Also read workspace file alpha.txt` to add a step while keeping unfinished work. Review file contents and any instructions the checklist missed.
- For exact wording in a new `.txt` or `.md` file, try `/work Create a text file called note.txt containing "Check and verify"`. Jarvis checks that the draft includes the quoted text with matching capitalization before writing it.
- For a comparison, try `/work Search online for Kyoto rainfall and search online for Osaka rainfall, then compare the two.` Each search step shows its query and up to three matching links. Jarvis looks for the topic keywords in the query and in a result title, snippet or URL. Different terminology can leave a step pending. A match confirms search coverage only. Check the linked pages before relying on a claim.
- For a task with specific public pages, try `/work Compare https://example.org/a and https://example.org/b` with your own links. Expand **Requested actions** to see which pages were read, where each link ended up after redirects and the saved excerpts. Jarvis includes excerpts from up to six completed page checks when continuing the task. Empty pages and common access-denied screens stay pending. These checks confirm a read. Use the research options below for checked quotations.
- To keep an objective in mind across ordinary replies, use `/goal <text>`. This saved reminder can be sent to the selected model. Choose **Work on goal** or type `/work` to start work explicitly. The button preserves your unsent draft and attachments. Clearing the reminder does not cancel a running task.
- Expand the progress card to inspect what the model reported and which tools completed, failed or were declined. After a pass, the same local model checks the request against the results with tools turned off. It can continue with the next step, ask a question or mark the output **Ready for review**. If that check finds totals, dates or other values that the model worked out itself in a saved data or text file, and no calculation or command ran, Jarvis asks for them to be worked out again, at most once per task. A corrected calculation script also replaces its earlier failed attempts, while failed tests and builds stay open until they pass. This is a model assessment. Check important results yourself.
- The task card tracks project tests, browser previews and recognized test commands such as `node --test`, `npm test` and `python -m pytest`. A successful project patch in the task marks earlier passes **Rerun after edit**. Each outstanding check must pass again before the task can reach **Ready for review**. Jarvis saves the test arguments across pauses and restarts. Reruns follow current permissions.
- Before reporting success, Jarvis compares each file edited through **Code folders** in this task with the last version it wrote. Expand the task log to see **Edited files**. In **Ask each step**, approve the local comparison or decline to pause. The comparison checks file contents and permissions and shares only the result. It covers the listed paths at the time of the check. It cannot detect changes elsewhere in the project or guarantee that the code is correct.
- Before a task reaches **Ready for review**, Jarvis also checks its workspace downloads and generated images against their saved contents, including outputs from earlier passes and resumed tasks. Expand **Task downloads** in the log for each result. Verification runs locally and compares bytes. It cannot establish whether a report is accurate or an image is what you intended.
- If a download changed or disappeared, restore the original and reply `/resume Check again`. To let the model retry missing workspace files under your current permissions, reply `/resume Recreate missing files`. The retry cannot overwrite an existing file or unlock a repeated image generation request. To explicitly leave out all currently flagged downloads, use `/resume Omit flagged downloads`. The other downloads still need to pass verification.
- If an edited file changed, disappeared or became unreadable, Jarvis flags it and marks earlier passing tests for rerun. Review the changes before resuming. You can restore the intended files and ask Jarvis to check again, give new editing instructions, or reply **Keep current files** to accept all flagged paths as found, including missing files. These appear as **Left as found**. Other edited files still require verification.
- To reopen one kept file in the same task, send `/resume Edit kept file src/report.js` with its actual relative path. Put the new instructions on the next line. Other kept files stay protected from Jarvis patches. Shell commands can still change files, so review them separately.
- For project work, Jarvis can look for up to eight literal phrases together. When Jarvis recognizes a task instruction such as `Run npm test`, a different command cannot satisfy that check. After an edit Jarvis asks the worker to rerun outstanding tests. Normal tool approvals still apply.
- To correct a running task, type in its progress card and choose **Send update**. If the approval window is open, choose **Change the task**, enter the correction and choose **Skip and update**. Jarvis withdraws the pending request and starts a new pass with the correction and any completed results. An action already underway can finish. Use **Pause** to interrupt it.
- If the model keeps getting the same tool results, Jarvis interrupts the loop and asks it to try a different approach. Another loop with no progress pauses the task for your input.
- Choose **Pause** or **Stop** to interrupt a task. Completed actions stay in effect. A denied step, a changed model, an invalid review or repeated passes without new tool results can also pause work. There is no fixed number of passes.
- Answer a question in the task card and press **Resume**, or type `/resume <guidance>`. Jarvis resumes the latest task in that chat. Use the same local model and reconnect the original folder if needed. You can request a change to a reviewed result with `/resume` followed by the change.

Jarvis saves progress after tool actions and between passes. Work continues in the [tray](#running-in-the-background). Quitting stops it. A restart does not run a task on its own or restore Auto-approve. The chat records the task, corrections, progress summaries, tool receipts and results, including command output. A saved task cannot grant access to a folder. Requests sent to another model omit local work messages.

### Working in a code folder

In either desktop chat, choose **Folder** or type `/folder`. Select a trusted project directory. The folder is shared between the two chat modes for this session. Disconnect it in the same menu. Reloading the window or quitting clears the selection. This is separate from the sidebar projects that organize conversations.

Enable **Code folders**. The examples below describe **Ask each step**. With Muse **Auto-approve**, chat requests apply edits immediately.

| Request | Result |
| --- | --- |
| `List project files` | List supported source, data and log files under the selected directory. |
| `List project files in src` | List supported files under one relative directory. |
| `Find "total" in this project` | Show case-insensitive text matches with paths and line numbers. |
| `Find "total" in project folder src` | Search only the selected subdirectory and its children. |
| `/code Where is loadSettings called?` | Ask the selected local GGUF model about matching source lines. |
| `/code [src] How is maxRetries set?` | Limit the question to the src directory and its children. |
| `/calls [src] loadSettings` | Find calls by name in JavaScript and TypeScript under src. |
| `/definition loadSettings` | Find declarations by name in the selected folder. |
| `Read project file src/main.js from line 20` | Return numbered lines. Omit the line number to start at the beginning. |
| `Read project file src/main.js from line 20 column 5598` | Continue a long line from the column Jarvis reports. |
| `Replace "count=2" with "count=4" in project file src/main.js` | Preview one exact replacement in the original file, then approve or decline. |
| `/patch` followed by a unified diff | Check the specified lines and apply the changes in one reversible batch. |
| `Create project file src/label.js: export const label="Total";` | Preview and create a new source file and any missing parent folders. |
| `Undo last project edit` | Reverse the most recent file edit in the connected folder. Repeat for earlier edits. |
| `Run project tests` | Run the default Node test suite. |
| `/run npm run build` | Run the project's build script and watch its output in chat. |
| `/run python -m pytest -q` | Test a Python project with the installed Python environment. |
| `/run git status --short` | Show changes in the selected repository. |
| `/shell npm test 2>&1 \| Select-String fail` | Run a full command line with pipes and several commands. |
| `/shell npm run dev &` | Keep a program running in the background. |
| `/jobs`, `/jobs 1` or `/jobs stop 1` | List background programs, read the output of one or stop it. |
| `/preview` | Open the project's `index.html` in a fresh offline browser and show a screenshot. |
| `/preview mobile dist/index.html` | Check a built page at phone size and look for layout or script errors. |
| `/apptest node server.js` | Start the project server, test its home page in a fresh browser, then stop the server. |

Use **Folder → Ask about code** in either chat to keep your current draft and attachments while you ask. Include a symbol or keyword. Jarvis ranks matches within the existing source search limits, selects up to eight excerpts across files and sends only the question and those excerpts to the local model. This operation follows your search approval setting. It cannot execute commands, edit files or search online. Excerpts appear in the chat history and exports and are omitted from later model prompts.

Each citation identifies an excerpt and a line within its file. Jarvis checks the references, matching terms, numbers and recognizable code identifiers against that line. It retries an unsupported draft once, then shows the matched lines if it cannot support an answer. It checks the source files again before displaying the result. Read the lines to confirm the model's interpretation. A missing match does not rule out other implementations.

For JavaScript and TypeScript, select a symbol under a code answer and choose **Find callers** or **Find definition**. You can also ask “What calls that function?” or “Where is it defined?” immediately after a result with one clear subject. Follow-ups search the original directory again under the current Code folders permission. After a restart, reconnect the original folder. The buttons preserve drafts and attachments in both chat modes.

The two navigation commands use a local parser. They work without loading a model or executing project code. Results include the file, line, column, enclosing function when available, and a short excerpt. Choose **More matches** to see the next 40 results. If the matching source has changed, restart the lookup to get current locations.

The parser recognizes direct calls, optional calls, constructors and named imports with aliases. This is a static search by name. It can miss indirect calls and can include unrelated names or a shadowed import. Jarvis reports unreadable files and parse failures separately. If the search reaches the file or size limit, narrow the directory.

Choose **More results** to continue a long listing or literal search. Each page follows your current approval setting and preserves your unsent draft and attachments. Models can request the next page using the cursor in the tool result. Jarvis remembers the latest 128 continuation points for the connected folder. If you reconnect it or change the source during a search, start a fresh search for consistent results.

For multi-file work, ask a tool-capable model to inspect the files and propose changes. It can request up to 12 edits per batch. Review every path and change. Jarvis checks for changes since review, verifies saved files, and attempts to reverse the batch if a write fails. Keep your own backup or use version control.

### Applying a diff in chat

Ask for a proposed change in a fenced `diff` block. When the reply finishes, choose **Review patch** to compare it with the selected folder. This button requests approval before writing, even during a Muse auto-approval session. It preserves pending attachments and your draft. You can also paste a unified diff below `/patch` and send it in either chat. **Sending the command yourself follows your current permission setting**, including automatic approval. The command runs locally and the diff stays in chat history and exports.

For example, if the third line of `src/main.js` is exactly `render(0);`, you can change that occurrence even if the line appears elsewhere.

```diff
/patch
--- a/src/main.js
+++ b/src/main.js
@@ -3 +3 @@
-render(0);
+render(1);
```

Use matching relative paths with forward slashes. Group all hunks for each file together. Jarvis checks line numbers, context, removed text and final newline markers before writing. Include an original context line for insertions in nonempty files. Use `--- /dev/null` and `+++ b/path` for new files. File deletion, renaming, permission changes and binary patches are unsupported. A batch can cover up to 12 files and must fit within 80,000 characters including the serialized edits. If the original lines have moved, regenerate the diff. The tool never runs the diff as a command.

### Saving, importing and undoing changes

**Folder → History** shows the state of the code folder before each edit or program and restores single files or everything, also after a restart. It keeps the newest 20 states for up to 14 days and 500 MB on this PC. Files that may hold keys or passwords are never stored, and files you changed later are only replaced after you confirm it. Turn it off or delete it in **Settings → Data**.

Open **Folder** in either chat. Start with **Latest edit** or choose several under **Review recent edits**. Jarvis lists changes from oldest to newest. If another editor changed the same file between two edits, select a shorter range.

- **Preview patch** combines the recorded edits into a unified diff. Jarvis tests the patch against the original text in memory. Later changes on disk stay out of this export. Check the surrounding source lines for private information before sharing. **Download patch** saves `Jarvis-changes.patch` in Downloads.
- **Import a patch** lets you choose a UTF-8 `.patch` or `.diff` file from disk. Choose **Review patch file** to check it against the selected folder. Jarvis recognizes Git’s quoted UTF-8 filenames, saves the diff in chat and requests approval before writing, even with Auto-approve enabled. The same file and size limits as `/patch` apply. A large export may exceed those limits.
- **Undo** reverses the selected edits together. Jarvis checks the files again, removes files created by that batch and cleans up only the empty folders Jarvis created. If another app changed a file, Jarvis leaves it alone.

These controls preserve your draft and pending attachments. Jarvis keeps about 32 MiB of temporary edit history for the connected folder, shared by both chats. Disconnecting or restarting clears it. Changes made by programs are outside this history.

Project tools support UTF-8 source, text, CSV, TSV, JSONL and log files up to 768 KiB. Hidden paths, common credential names, dependencies and linked files stay closed. Folders named `dist`, `build` or `out` open when you name them, for example `List project files in out`. A general listing or search skips them and says so. Listing stops at 600 source files. Search stops after 100 matches, 4,000 files or roughly 32 MiB of source. Review the chosen directory carefully. Source, data and log files can still contain sensitive data. Approved model actions can send file contents, paths or test output to your selected model. Requests and replies can remain in chat history and exports.

### Running project commands

**Programs run with your account permissions.** The selected folder sets the working directory. Programs can change files anywhere your account has access, use accounts and contact the network. The file filters and Undo above do not apply to commands. Only run code you trust. Keep secrets out of arguments and output because chat history and exports include them.

- In **Ask each step**, review the request in chat and confirm the program in the desktop prompt. In **Auto-approve**, the desktop prompt offers a separate unchecked option to trust all commands for this folder in both chats. Leaving it unchecked allows one run.
- When **Auto-run** appears on the folder button, choose **Folder → Ask before running commands** to restore prompts. Switching models, turning off Auto-approve or Code folders, disconnecting the folder, or restarting ends the grant. Use **Stop** to interrupt a running command. Completed changes stay on disk.
- Type `/run` followed by one installed program and literal arguments. Use quotes around spaces. Jarvis looks for the program on the system path outside the project and launches it without an interactive shell. Use an installed interpreter such as `node` for local scripts. Programs receive a reduced set of environment variables. Commands time out after 15 minutes. **Run project tests** uses `npm test` if the root package declares a test script, otherwise `node --test`, with a four-minute timeout.
- Chat shows live output, elapsed time and the exit status. Each command keeps up to 64,000 characters of combined output plus omission markers. Jarvis keeps recent lines and reserves space for the first recognizable error if it would otherwise disappear. It can miss unfamiliar error formats.
- Expand a completed command and use **Find in output**. Press Enter for the next match or Shift+Enter for the previous match. Search is local, literal and case-insensitive. **Copy** copies the whole captured log, including any omission markers.
- Direct `/run` bypasses inference. The next reply in the same chat with the same local GGUF and connected folder can use an excerpt. When a model requests a command it receives an excerpt and status. With Code folders enabled, the model can request more of that captured output under your current permissions. Reading or searching the log does not run the program again. A resumed task can inspect its own last saved command output.

### Shell commands and background programs

`/shell` uses Windows PowerShell 5.1 on Windows and `sh` elsewhere. It needs the same approvals as `/run` and has the same access to your PC. The time limit is five minutes unless the model asks for another, up to 30 minutes.

**Commands to check carefully.** Jarvis points out commands that can delete files, erase disks, discard or publish Git work, run downloaded text, contact other computers, change PC settings or end programs. These ask every time, even in a folder you trust. The check looks for known patterns only. It does not make an unknown command or script safe.

**Background programs** keep running after the reply, up to six at a time and for up to 12 hours. The model can wait for a line of output, such as "listening", before it continues. They stop when you use `/jobs stop`, disconnect the folder, choose **Stop current work** in the tray or quit Jarvis. The **Sandbox** panel lists them with a **Stop** button.

### Fixing a failed project test

With a local GGUF selected, choose **Fix and retest** beneath a failed test command in either chat. Keep the original project folder connected. The button appears for **Run project tests** and recognized test commands such as `/run node --test total.test.cjs` and `/run python -m pytest -q`. Ordinary scripts, stopped commands and startup failures do not get a repair button.

The task can search the saved failure, inspect project files, propose edits and rerun the original test command. It follows your current approvals, including any command trust for this folder. Check edits carefully, particularly changes to scripts or tests. A command can behave differently after an edit. The test must exit successfully after the last Jarvis edit before the task is ready for review. A passing test covers only the behavior it checks.

### Testing a local web page

Enable **Code folders** and **Interactive browser**. Choose **Folder**, select your project, enter a relative HTML path and click **Preview**. The result shows a screenshot, controls and any errors. Click a control name to add a step, add the text you expect, then choose **Run on desktop** or **Run on phone**. Each run opens the page from scratch. Click the screenshot to download it.

You can also type a test directly in either chat. Use Shift+Enter for a new line.

```text
/preview mobile index.html
click Add
expect Total 1
click Add
expect Total 2
```

Use the exact control names shown in the preview. Forms also support `fill Quantity = 7`, `select Fruit = Pear` and `enter Search` to press Enter in a field. Include an `expect` step to check what happened.

For form tests in `/preview` and `/apptest`, check the actual controls after interacting. These checks wait up to 3.5 seconds for the requested state to settle. Field values and option labels must match exactly, including capitalization. Only the field itself counts. Matching words elsewhere on the page cannot satisfy the check.

```text
/preview mobile order.html
check Pickup
fill Quantity = 7
select Fruit = Pear
click Recalculate
expect-checked Pickup
expect-value Quantity = 7
expect-selected Fruit = Pear
clear Quantity
expect-empty Quantity
uncheck Pickup
expect-unchecked Pickup
```

Use `check` to choose a radio option and select another option to change it. For a checkbox or switch, `check` and `uncheck` leave a matching control alone. Jarvis checks that the page retained each change for a short interval. Sites that reformat a value, replace a field, or navigate away immediately can fail this check. Verify the final result separately with an assertion or server response after submission.

If a preview fails, select Muse and choose **Fix and retest** on the failed result. This task can inspect and edit files in the selected folder and rerun offline previews using your current permissions. Jarvis requires the same test to pass on the same screen size after the last project edit. If you change the steps, run the new test first. For work that also needs commands, such as rebuilding the site, start a regular task with `/work`.

The preview runs local HTML, CSS and JavaScript in a separate browser. It can load supported project assets up to 5 MiB each, including files under `dist`, `build` or `out`. Build the project first if necessary. The preview blocks external requests and cannot run a back end or connect to a development server. A missing dependency can therefore cause a preview error.

Use test data. Steps, field values and results remain in chat history. Screenshots stay in `data/previews` even after chat deletion. Direct previews run locally. A follow-up with the same local GGUF and folder can use the latest result. When a model requests a preview, it receives page text, controls and diagnostics. Screenshots stay on this computer.

### Testing an app with a server

Enable **Code folders** and **Interactive browser**. In **Folder → Test an app with a server**, enter a foreground start command and a page path such as `/cart`. Click **Start and test**. Review the command just as you would with `/run`. Each run starts a new server process, opens a fresh browser and stops the server when finished. **Stop** interrupts the test and disconnecting the folder cancels it.

The app must listen for HTTP on `127.0.0.1` and use the temporary port Jarvis assigns. Jarvis sets `HOST=127.0.0.1`, `PORT` and `BROWSER=none`. For programs with command-line options, use `{port}` in the arguments. For example, a dev script accepting host and port flags can use `/apptest npm run dev -- --host 127.0.0.1 --port {port}`. Startup allows 60 seconds. Use a foreground command that keeps running for the duration of the test.

To check both a form and its API, try the following in either chat with a test app that uses these controls and endpoints.

```text
/apptest mobile /cart node server.js
fill Item = Pear
click Save
response POST /api/items 201
expect Saved Pear
```

Expand **Server responses** to see up to 80 recent requests. Click a response to add a check to the test. The `response` step checks the method, path and HTTP status in the order received. Omit the query string. It counts requests started after the last interaction, or during page load if there was no interaction. Each response can satisfy one step.

**Fix and retest** lets the local model inspect and edit project files and rerun the original command and steps. The same command approvals apply to every run. If the server exits before it can show a page, Jarvis keeps the test and the server output so you can still start a repair.

**Use a trusted project and a test database.** The browser can reach the assigned app, its HTTP API and WebSockets on that same host and port. Other hosts and ports, socket redirects and service workers are blocked. The server process has your account permissions and can access the network. Form submissions and server actions can change real records. Stopping the server leaves those changes in place. Keep secrets out of paths, commands, fields and logs. Chat history includes test details, command output and screenshots. A model that requests the test receives page text, results and a server output excerpt.

### Testing live updates

An app can exchange WebSocket messages on its temporary HTTP server during `/apptest`. For a counter that listens on `/score`, check the outgoing request, the reply and the text that appears on screen.

```text
/apptest mobile / node server.js
socket open /score
click Add
socket sent /score add
socket received /score Total 1
expect Total 1
```

Open **WebSocket activity** in the result and click an event to add a step. The list shows up to 80 recent events with connection numbers, paths, message sizes and close codes. It omits query strings and message contents. Steps, visible page text, screenshots and server logs can still contain sensitive data.

Use `socket open /score` before the first interaction to check a connection made on page load. After each interaction, checks look for new events in order. A checked reply must come from the same connection as the checked send on that path. Append exact, case-sensitive text to a sent or received step, or omit the text to accept any message, including binary data. To check a clean close, add `socket closed /score 1000`. Each check waits up to five seconds. The relay uses the test browser’s cookies, supports messages up to 8 MiB and closes when the test ends. Static `/preview` pages remain offline.

### Schedules, connected apps and images

Enable the relevant tool in **Plugins**. These examples describe **Ask each step**. With Muse **Auto-approve**, chat requests can run immediately. The scheduled task manager also opens from the sidebar.

| Command | How to use it |
| --- | --- |
| `/schedules` | Add, edit, pause, run or delete a task. Open a task’s results to read its last 20 runs. |
| `Remind me in 10 minutes to stretch` | Review the reminder text and first run time. |
| `Remind me every Monday at 9 am in New York to call` | Keep the weekly reminder at 9 am in New York as clocks change. |
| `Remind me on 2027-07-12 at 4 pm in Tokyo to check in` | Set a one-time reminder using the Tokyo calendar. |
| `Schedule a web search every weekday at 9 am for Mumbai weather` | Send that exact query to search providers at each run. Enable Online Search. |
| `Schedule a prompt every day at 6 pm to suggest a writing exercise` | Run a self-contained prompt with the selected local GGUF or Codex agent. Each scheduled Codex run uses your cloud allowance. |
| **Schedules → Do a task with tools** | Let the selected model work with the read-only tools you tick, such as web search or workspace files. |
| `/apps` | Choose **Find apps**, then **Link app** for an available service. Open **Actions** to review its operations and enter inputs. |
| `Search my Gmail for receipts` | After linking Gmail, approve a single search. Google Drive and Google Contacts support the same wording. |
| `/image a blue paper boat on a lake` | Approve a cloud request for one image. Attach one JPEG or PNG up to 8 MiB to request an edit. |
| `/images` | Browse saved images and download a copy. |

**Managing a task in chat.** Ask “Show my reminders” for just reminders or “Show my schedules” for all saved tasks. Reply with the number from that list. After creating or changing a single task, you can refer to it as “it” in your next message.

| Follow-up | Effect |
| --- | --- |
| `Pause schedule 2` or `Resume it` | Stop or restart future runs. Pausing keeps the task and its history. |
| `Move it to 4 pm` | Change the time on the next due date in the saved time zone. Future recurring runs follow the new time. |
| `Move reminder 1 to tomorrow at 9 am` | Set a new date and time. For a weekly task this also changes the weekday. A paused reminder stays paused. |
| `Delay it by 30 minutes` | Postpone only the next run. The delay must end before the following run. |
| `Skip its next run` | Skip one occurrence of a repeating task. |
| `Rename reminder 1 to "Call Sam"` | Replace the reminder text. Use the editor for web searches and AI prompts. |

Select a task under a reply to **Edit schedule** or read its **Results** without losing a draft. The selector applies to those two buttons. Typed numbers always refer to the last schedule reply in that chat. Ask for a new list after another conversation turn or if the task ran or changed. Use **Schedules** to delete tasks.

These direct commands work locally in both chats and use your current permissions. A tool-capable model can also request changes after listing tasks in the same turn. In that case the selected model receives the list and the result. Review the target and timing, especially for cloud prompts. If a task changes during approval, Jarvis leaves the newer version in place.

**When tasks run.** Approving a repeating schedule authorizes the reviewed text and interval for future runs. Keep Jarvis open or in the tray for on-time delivery. After a restart, one missed run per schedule can catch up, unless you chose **Skip that run**. Pausing skips missed times. A change of tool policy, disabled tool or different selected model can prevent a run. Scheduled prompts have no chat history, computer controls or other tools. Web searches return source links. The desktop app uses generic notifications to keep task text private.

**Tasks with tools and phone delivery.** A scheduled task uses only the tools you ticked, without asking again, and only to read. It keeps the model you chose when you change the model for your chats. Under **Send results to**, choose a paired chat to get results in your messaging app. Jarvis tries again if the app is offline. Unpairing the chat stops deliveries.

**Cloud access.** Images and connected apps require a signed-in native Codex CLI, even when a local model handles chat. Finding apps checks the services and actions available to that account. Linking enables access in Jarvis. Unlinking removes that access locally. Each action has its own approval. Check the destination and inputs, especially for operations that can share data, make changes or use credits. Standalone app searches run without sending a model prompt. Model-requested actions can return results to the selected model. Direct image requests send the approved description and any reference image. Chat transcripts and exports can contain requests and results.

**Time zones.** Choose a time zone in the schedule editor or put it immediately after the time in chat. Without one, Jarvis saves the computer’s zone. The approval shows both the task’s time and this computer’s time. Daily, weekday, weekly and monthly tasks follow the saved zone even if you travel. Hourly tasks use elapsed time. Jarvis rejects a first run in a skipped or repeated hour. Later recurring runs skip a missing time and use only the first occurrence of a repeated time.

### Examples to try with a local GGUF

| Request | What happens |
| --- | --- |
| `Make an Excel spreadsheet with Apples 8 and Pears 3. Call it Fruits.xlsx.` | Review the generated contents, then allow saving. |
| `Create a text file called Report.txt using online sources about rivers.` | Review a web search and then a separate file creation. |
| `Save this as Notes.docx` | Save the previous reply. For a spreadsheet, use tab-separated rows. For slides, use a title on the first line of each slide and separate slides with a line containing three hyphens. |
| `List my files` or `Read file Report.txt` | Inspect the Jarvis workspace. |
| `Replace "rivers" with "streams" in Report.txt and save as Revised.txt` | Save an edited copy if the text occurs exactly once. |
| `Replace "April" with "May" in Brief.docx and save as Updated.docx` | Edit a Word file from the Jarvis workspace and keep the original. The same command works with PPTX. |
| `Run JS: [17,25].reduce((a,b) => a+b)` | Review and run a short calculation in isolated QuickJS with no disk, network or Node APIs. |
| `Open https://example.com` | Open a public page in this chat. Use the page controls or ask a follow-up question. |
| `List my open windows` | Show current Windows titles and process IDs after approval. |

### Desktop browser panel

Choose **Browser** in the sidebar or click a web link in a reply to open a page beside the chat. Enter an HTTP or HTTPS address, or enter search terms to search DuckDuckGo.

- Choose **+** for a new tab. Links from chat open alongside your current page or switch to the same address if it is already open. Switching tabs keeps the previous page, form entries and navigation history. Close a tab with its **×**. Closing the browser panel clears all its tabs.
- Choose **Find** or press **Ctrl+F** with the browser focused. Use **Enter** and **Shift+Enter** for the next and previous matches. **Esc** closes Find. The search resets on a page change or tab switch.
- Select text on the page and click **Attach text** to add it as a text file to the current draft. With no selection, Jarvis takes up to 32,000 characters of visible page text.
- With two or more tabs, choose **Attach pages**, select pages and click **Review text**. Jarvis takes a separate copy of the visible text from each selected tab, up to 32,000 characters per page. You can edit each copy before choosing **Add to draft**. Check for private details. The draft can hold up to eight attachments total. Use `/doc` with a local model for questions about long attachments.

The panel shares one temporary session across tabs and both chat modes. It is separate from the interactive browser tools. Closing the panel ends the session. Downloads and site permission requests are blocked. Opening pages and adding text to a draft never send it to a model. Attachments already in a draft stay there when you close the panel.

### Browsing across messages

Enable **Interactive browser** in Plugins and use **Ask each step** or Muse **Auto-approve**. Type `/browse https://example.com` in either chat. Jarvis opens a separate browser with no access to your existing tabs or signed-in profile. The preview shows the last inspected page. Use **Read page** to update it after a site changes.

- Click a recognized link, button or field in the preview or open **Page controls** for the full list. **Fill** updates the field on the site. **Press Enter** can submit it. Avoid entering private information. Do not use it for purchases.
- Use **Check**, **Uncheck** or **Clear** in the control list, or type `/browse check 3`, `/browse uncheck 3` or `/browse clear 1`. The preview shows checkbox, radio and switch states and the selected option. If a field changes while you review the action, Jarvis stops and asks for a fresh read. If a page rejects a change, check the page before trying again. Form verification checks the local control only. It cannot confirm that a server saved the change.
- Compare pages by typing an address in **New tab** or choosing **New tab** beside a link in **Page controls**. Try `/browse new https://example.org` or `/browse new 4` for link number 4. Links marked to open in a new tab use their checked destination directly. JavaScript pop-ups are closed.
- Click a tab title to switch back, or use `/browse tabs` and `/browse tab 1`. Each page retains its own navigation history and form state while it remains open. **Close tab** or `/browse close tab` closes the current tab and returns to the most recently viewed remaining page. **Close all tabs** or `/browse close` ends the whole session. If a tab changes address while you review a switch or closure, use **Read page** to refresh the choices.
- **Sign in** opens a separate window at the site. Sign in there yourself, wait for the page to load and close the window. Jarvis does not see what you type. It keeps the session for that site, encrypted for your account on this PC, and uses it when you open the site here. You can also type `/browse sign in https://example.com`. Only you can start this, never a model. Remove saved sign-ins under **Settings → Data**.
- On a site where you are signed in, each action that can change something asks first, even with Auto-approve.
- Type `/browse upload 4 Report.pdf` to put a workspace file into file field number 4, or `/browse download 7` to save the file behind control number 7 to the workspace. Both ask every time. Jarvis never opens a downloaded file by itself.
- Use **Find**, **Up**, **Down**, **Back**, **Forward** or **Close page**. You can also type commands such as `/browse find shipping`, `/browse click 3` or `/browse close`.
- If a result takes time, type the words you expect in **Find on page** and choose **Wait for text**, or type `/browse wait Results ready`. Jarvis waits up to 12 seconds on the current page, then shows the matching section and its controls. This leaves the previous action alone. If the page changes address or the wait times out, choose **Read page** to see what changed.
- Ask a model with tool support to compare tabs or continue on the page. It must read the page again before using its controls. Direct browser commands run without a model. When a model uses the tool, it receives the active page text and controls plus tab numbers and hostnames. Switching tabs makes the newly active page available under the current permission setting.

Each conversation has a separate browser. Tabs within one chat share cookies and site storage. All tabs close after 10 minutes without browser use, when you switch models, disable the browser, delete the chat or reload the desktop app. Jarvis keeps the preview image in memory. Commands, site addresses and model replies can remain in chat history. Direct **Fill** commands omit the entered value from the saved request.

### Analyzing data

Enable **Data analysis** in Plugins. Attach a CSV, TSV or XLSX file in either chat, then choose **Analyze locally**. Jarvis keeps your draft and saves the extracted data and result in that chat. The button and `/analyze` commands run on this PC without calling a model, even when a cloud model is selected. Sending a normal message with an attachment shares its contents with the selected model.

| Request | Result |
| --- | --- |
| `/analyze` | Check missing values, counts, totals, averages, medians and ranges by column. |
| `/analyze sum Sales by Region` | Compare regional totals in a bar chart. |
| `/analyze line chart Revenue by Month` | Plot monthly totals in the order the months appear in the data. |
| `/analyze median Sales by Region where Channel=Retail` | Calculate medians for retail orders only. |
| `/analyze 2 count rows by Department` | Count rows using the second attached table or worksheet. |
| `/analyze join 1 and 2 on Customer ID = ID` | Keep every order from table 1 and add matching customer details from table 2. |
| `/analyze inner join 1 and 2 on Customer ID = ID then sum Amount by Region` | Total the matched orders by customer region. |
| `/analyze unmatched join 1 and 2 on SKU` | Show rows in table 1 whose SKU is blank or missing from table 2. |
| `/analyze full join 1 and 2 on SKU` | Include all rows and label each as Both, Left only or Right only. |

Use the headers in the file. The first nonempty row must contain unique column names. Numeric calculations skip blanks and require plain numbers. Excel formulas use their saved results. Recalculate and save in Excel first if those values are missing or stale. For follow-ups, stay in the same chat with the same model selected. Attach the file again after sending another document.

Choose a chart type or **Table only**. **Save PNG** captures the displayed page. **Download Excel** includes all rows in the result. With local Muse and JavaScript enabled, `Run JS: tables[0].rows.length` counts rows in the first table. Each table exposes its source, column names and rows of cell strings in the isolated JavaScript environment.

### Joining two tables

Attach two CSV or TSV files, an Excel workbook with multiple sheets, or a combination of these. Select **Join tables** in either chat. Choose which table goes on each side and which column in each table holds the matching key. Select **Joined rows** to inspect individual records, or choose a calculation, measure and optional group. Click **Analyze locally** and review the match rule. Jarvis saves the attached tables and result in this chat. The picker and explicit `/analyze` commands work without sending data to a model.

Keys are compared as case-sensitive text after trimming surrounding whitespace. Blank keys never match. `001` and `1` are different. If the column names are the same on both sides, you can supply a single key after `on`. To distinguish identical headings in a calculation, use table numbers such as `1.Amount` and `2.Amount`.

Review the match counts above the result. A repeated key produces a row for each matching pair. Jarvis stops calculations when one left row would match multiple right rows. If several left rows share a key, right-side values appear once per matching left row. To total orders, select the amount from the orders table. Choose **Download Excel** on joined rows to preserve all fields as text, including IDs with leading zeroes.

### Reading attachments and screenshots

**Switching models in a chat.** The transcript stays visible to you. Jarvis omits protected exchanges from the history sent to a different model, including attachment names and answers based on those attachments. When a reply uses history containing protected material, Jarvis keeps that reply with the same model too. Ordinary exchanges remain available. For a local server, Jarvis checks the selected model as well as the server address. With automatic selection, it checks the model that answered. If **Save this** refers to a private answer, switch back to the original model and retry. Jarvis will never silently select an older answer. You can still explicitly attach a file to another model.

**Searching saved files.** With **Workspace files** enabled, ask a question such as “What is the shipment reference in Inventory.txt?” Jarvis gives the model a way to search the extracted text for a phrase or read successive sections. Each call follows your current permissions. A local model sees up to 5,600 characters per section and a continuation position when more text is available. It can request another section or search without attaching the entire file. Use `Read file Inventory.txt` to display a supported file directly in chat.

**Reusing saved files.** Open **+ → Saved files** in a chat, use the saved-files icon beside **+** in Assistant Mode, or type `/files` in either chat. The list includes files from the local Jarvis workspace and generated images across chats. Search by filename or extension, select files and choose **Add to draft**. You can also use **Add to draft** beside a previous download. The picker keeps your unsent message and existing attachments. It never sends a message automatically.

New chat downloads and **Add to draft** links check that the saved bytes still match the original output. If the contents changed, open **Saved files** to review the current copy. Jarvis stores a SHA-256 digest with each new result. It does not keep a hidden backup. Older links created without a digest still open the current file by name.

The attachment limit is eight files totaling 8 MiB, including anything already in the draft. Larger files and WebP images are available for download. Select **Read text locally** for a local preview of supported attachments. Check the model picker before sending an ordinary message, since a cloud model may receive the attachments.

**Combining and rearranging PDFs.** Enable **Workspace files**. Attach one to eight PDFs totaling up to 8 MiB in either chat, then expand **Arrange PDF pages**. Use the arrows to change file order. For each file, enter `all`, a range like `2-6`, a list like `5,1,3` or a reverse range like `4-1`. Repeated page numbers make additional copies. Choose the clockwise rotation and an unused filename, then select **Save PDF locally**. Jarvis keeps your draft and writes a new file after checking page count and rotation.

- To combine uploads in attachment order, type `Merge attached PDFs as Packet.pdf`.
- To reuse a workspace file, try `Extract pages 5,2-3 from Packet.pdf and save as Short.pdf` or `Merge Short.pdf and Notes.pdf as Combined.pdf`.
- To interleave attachments, type `Arrange attached PDFs as Packet.pdf:` followed by selections on separate lines. For example, put `1: 1`, `2: all @90` and `1: 2-4` on three lines to insert the rotated second file after page one of the first file.

These commands and the attachment control run locally under the current tool permissions. Jarvis copies PDF pages, including scans, without OCR. Use unlocked, unsigned, flat documents. Forms and non-link annotations can prevent copying. The new file omits bookmarks and interactive link targets. Page selection is not redaction. The output may retain shared resources. The limit is 1,000 output pages and 16 MiB per saved copy. Workspace sources may total up to 32 MiB.

**Editing Excel cells.** Enable **Workspace files** and attach one XLSX workbook up to 8 MiB in either chat. Open **Edit cells**, enter one change per line, choose a new XLSX name and select **Save copy locally**. Jarvis checks the new values by reopening the copy. It keeps the original intact and leaves your unsent draft alone. The changes appear in the chat, so keep private cell values in mind when exporting it.

For a workbook already in the workspace, send a message like this one.

```text
Set cells in Orders.xlsx and save as Updated.xlsx:
Sales!B2 = 42
Sales!C2 = "Paid"
Sales!D2 = true
Sales!E2 = ""
```

In a single-sheet workbook you can omit the sheet name. Quote identifiers and long numbers to keep them as text. Use `""` to clear a value. Formula-like input stays literal text. A batch fails without saving a partial copy if any target is invalid, duplicated, hidden, protected, merged or part of a formula range. Use a standard unsigned, macro-free workbook. Styles on existing cells are retained. New cells do not extend Excel tables or inherit adjacent formatting.

Jarvis preserves formulas and clears cached formula results across sheets so old totals won't appear as current. Open the copy in Excel and recalculate before relying on the totals. Other package contents such as notes, links and hidden sheets can remain in the copy.

**Editing Word and PowerPoint copies.** Enable **Workspace files** and attach one DOCX or PPTX up to 8 MiB. Choose **Edit a copy**, enter the original phrase, replacement and new filename, then choose **Save copy locally**. A blank replacement deletes the phrase. Your unsent chat text stays in the message box. If you decline the edit, you can revise the fields and retry.

You can also type `Replace "April" with "May" in the attached file and save as Updated.docx` using straight quotes and the same extension as the original. The form and this exact command run locally in either chat and follow your tool permissions. Jarvis saves the request and download link in chat and keeps the edited file in its workspace. It does not retain the raw upload in the chat.

Choose text that appears exactly once within an ordinary body paragraph or slide text box. A replacement spanning several styles uses the first matched style. Keep the text on one line. Use unsigned, macro-free documents with up to 80,000 extracted characters. Jarvis checks the extracted text after editing. Review layout in Office, especially after inserting longer text. The copy retains other package contents, which can include comments, notes and metadata.

In either chat, paste a screenshot, drop files into the message box or choose **Attach files**. Use **Read text locally** or type `/ocr` to preview and copy text on this PC. The preview leaves your draft and attachments in place. It does not create a message, contact a model or send a file to a cloud service.

On Windows, local GGUF chat and the preview use Windows text recognition for PNG, JPEG and PDF pages with no embedded text. A suitable OCR language must be installed. Ask Muse a question like “What order number appears on this receipt?” Check important numbers against the original. OCR can miss handwriting, unusual layouts and text in images on PDF pages that already contain searchable text.

With Computer Use enabled and a local GGUF selected, **Read the text on my screen** captures all monitors, saves the screenshot in `data/screenshots` and transcribes visible text. The current tool permission applies. Close sensitive windows first. For full visual analysis of an attached image, choose a model that can see, or set up the image helper below. For edits, use `/image` with one PNG or JPEG. Those cloud features send the image for the current turn.

#### Pictures with a local model

Local GGUF models here can read text in pictures but cannot see what a picture shows. Under **Settings → Answers → Image helper**, choose a connection that can see. It describes each picture you attach, and the local model works with that description and the recognized text. Pictures you attach to a local chat are then sent to that connection. The helper is off by default. Cloud models that support images receive them directly.

**Long documents.** Attach files to `/find pump pressure` for a local, case-insensitive literal count and up to 12 excerpts. Use `/doc What is the pump pressure?` with Muse or another local GGUF for an answer based on up to eight passages ranked by matching keywords. Include terms from the document. Without new files, both commands reuse the latest selection or upload in this chat. Results identify lines in extracted text and PDF pages where available. Check OCR and passages against the original. Jarvis checks numbers, signs and common measurement units against the passages cited for each claim. If the draft fails, the local model gets a second attempt with exact quotations. If those checks fail too, Jarvis shows the source excerpts. These checks cannot verify every claim.

**Search chat documents.** Use this button under an earlier attachment or search to choose up to eight files from the current chat. Filter by file name or message. Filtering keeps checked files selected. Choose **Find exact text** for a local search or **Ask local model** for a question. Jarvis numbers the files to distinguish versions with the same name. It includes a passage from each file with matching keywords and flags files with no matches. Your unsent text and attachments stay in the composer.

These commands accept up to 1,000,000 extracted characters across ordinary text, source code, searchable PDFs, DOCX and PPTX. Workbook and OCR limits still apply. Both commands save the extracted text and results locally in the chat, which can be exported. Neither uses cloud inference. Ordinary follow-up messages omit the command exchange, so use `/doc` again for another question.

**Files and privacy.** Regular messages accept up to eight files totaling 8 MiB and 80,000 extracted characters. Text extraction also supports UTF-8 files, source code, searchable PDFs, DOCX, XLSX and PPTX. Sending a message includes the extracted text for the selected model and saves it in chat history and exports. Attached image bytes are omitted from the transcript. Created files stay in `data/workspace`. Click the link beneath the reply to download a copy. Existing files are preserved.

**Desktop on Windows.** Choose **Desktop** or type `/desktop`. Enter an installed app name, choose **Find apps** and review the exact Windows entry before opening it. Choose **List windows** to inspect an open window. Filter its controls and review the target and action before approving. Jarvis can interact with controls that the app exposes through Windows accessibility. Inspect again after an action, if the window changes or after three minutes.

Each step in the Desktop panel asks for approval and runs locally. When you ask for desktop help in chat, approved results can reach your selected model, including window titles and control labels. Avoid passwords and sensitive pages.

**Computer controls.** On Windows, use `/computer windows` before a manual keyboard or click action. Replace 1234 with the target process ID in `/computer type @1234 hello`, `/computer key @1234 ctrl+s` or `/computer click @1234 400 350`. Jarvis checks foreground focus after approval. Model-driven actions must use a window listed during that reply. Review every destination and action. Avoid passwords and sensitive pages.

### Searching in local chat

Enable **Online Search** under **Plugins**. In either GGUF chat mode, start a request with “Search online for …” or “Search the web for …”. Jarvis sends the query through the selected permission policy before asking the model to answer. With **Ask each step**, review the query and choose **Allow once**. For a local weather or AQI request, Jarvis may first ask which city or postal code to include.

The numbered **Web sources** links come from search results and stay with the reply. If the local model omits citations or gives a number, domain or link missing from its cited results, Jarvis can show the search excerpts instead. Search snippets can lack a current reading or timestamp. Use `/search your query` to inspect the results directly.

### Weather and air quality

With **Online Search** enabled, try `/weather Mumbai`, `/weather Paris, France tomorrow`, `/weather Berlin 7 days` or `/aqi Delhi` in either chat. Use `/weather` alone to get a city or postal code field. Choose a location if prompted. The buttons under a reading refresh that place, change the forecast period or temperature scale, or switch between weather and air quality. Each lookup follows the current permission policy. Attached files and unsent drafts stay in the composer when you use a button.

Local GGUF chat also understands questions such as “What is the weather in Mumbai?” and immediate follow-ups like “What about tomorrow?” or “AQI there?”. Explicit web searches still use the search provider. Direct lookups use [Open-Meteo](https://open-meteo.com/en/docs) without a model call. The [free service is for noncommercial use](https://open-meteo.com/en/terms). Open-Meteo receives the city, postal code or saved place ID for [geocoding](https://open-meteo.com/en/docs/geocoding-api), then the selected place’s public coordinates for the reading. Jarvis does not read device location for this. Place names and IDs stay with the result in chat history. With **Ask each step**, declining stops both requests.

Times are local to the selected place. A seven-day forecast starts today. Temperatures default to Celsius and wind speed uses km/h. [Air quality](https://open-meteo.com/en/docs/air-quality-api) is a modeled US AQI estimate from CAMS, with PM2.5 when available. A local station or another country’s AQI scale may show a different value. Jarvis rejects readings more than 90 minutes old and forecasts with mismatched dates.

### Research with sources

With Muse Glimmer or another local GGUF model selected, enable **Online Search** and choose **Ask each step**, **Web only** or Muse **Auto-approve**. Research works in both chat modes.

- Type `/research What does the JavaScript Array map method return?` to search and read up to three pages. Jarvis tries different sites first and moves on when a page is unavailable.
- You can also type “Summarize this page” or “Compare these two reports” followed by the public links in a local chat without attachments. Jarvis reads up to four supplied links directly and checks quotations against the pages. Use `/research` for a specific question about those links.
- Type `/research Compare the figures` followed by up to four public links to read those pages directly. The links and question stay out of the search engine.
- Choose **Read sources** on a new local search answer to check its original links without repeating the search. Select the original local model in the same chat. This leaves unsent text and attachments in the message box.
- Expand **Ask about sources** under a local search or research answer to ask a different question. Check the links you want to use. **Saved passages only** works offline, even in Chat only mode, using the quotations stored with that answer. The original retrieval times are preserved. For a fresh reading, choose **Read selected pages online**. This requests only the selected pages under your web permissions. Neither option sends the question to a search engine. The new answer renumbers citations to match its own source list.
- **Refresh sources** rereads all pages from a research answer using the same question. Each follow-up uses the original local model in the same conversation. Unsent text and attachments stay in the composer.
- Immediately after an answer with saved quotations, try “Using source 2, what changed?” or `/sources 1,2 What was the difference?`. To fetch a fresh copy instead, start with “Reread source 2, what changed?”.
- Click a numbered citation to visit its source. Expand **Supporting passages** to see the quoted text and when Jarvis read each page.
- Under **Download report**, choose **PDF** or **Word** on a saved research answer in either chat. The report includes the question, findings, clickable references, supporting quotations and page read times in UTC. It preserves notes about missing pages or reused passages. This works offline and leaves your draft intact. Opening a link in the downloaded report visits the original website.
- To keep a copy in Jarvis, enable **Workspace files** and send `Save this as Report.docx` or `Save this as Report.pdf` immediately after the research answer. This follows your tool permissions. A `.txt` copy includes the same passages and URLs in plain text. Ordinary search snippets have no saved page reads. Choose **Read sources** first to prepare a research report.

In **Ask each step**, review each search and page separately. Declining a page ends that research request. Only the query goes to the search engine. Web servers see requests for their pages. Use public links without secrets or login tokens. Research has no access to your signed-in browser. It reads public text, HTML and searchable PDFs up to 5 MiB. HTML and text are sampled from the first 80,000 characters. PDFs over 80,000 characters and scanned PDFs are skipped. Interactive sites may need `/browse`.

The local model gets the current question and selected passages. It has no tools while writing this answer. Jarvis checks that each quote occurs in the cited passage and checks the figures against it. It retries an unsupported draft once, then keeps only findings that passed those checks. These checks cannot establish that every claim follows from its quote or that a source is accurate. Check important results yourself. The answer, links, quoted passages and retrieval times stay in chat history. Switching to a different model omits these research turns.

## Screens and controls

- **Home / Chat** shows the animated globe on a new chat. The sidebar includes search, projects, assistants and recent chats. Use **More options** beside Settings for Desktop, Schedules, Plugins, the model picker and GPU readings.
- **Plugins** shows 45 catalog preferences and any additional linked apps. Use **Connected apps** to find services available through the signed-in account. A catalog switch alone grants no account access.
- **Assistant mode** lets you choose a built-in assistant or create one with its own avatar, instructions and chat history.
- **Commands** appear when you type `/`. Use `/help` to list them, `/goal` to set a goal and `/debug` to inspect the current configuration.
- **Built-in tools** have separate switches on the Plugins screen. Computer Use can take screenshots and control the PC. Switch it off when you do not want that capability.
- **Settings** fill the window and save every change at once. Use the search field to find a setting. **Ctrl+,** opens them.
- **Providers** connects over 300 services by API key, or OpenRouter and ChatGPT with your account. Keys are checked first and stored encrypted by the desktop app. **Add your own provider** takes any OpenAI-compatible server. Claude and Gemini use API keys, because Anthropic and Google do not allow other apps to offer their account sign-in. If Claude Code is installed, Jarvis can also ask it for text answers.
- **Models** switches single models on or off. **Ctrl+'** opens the model picker with search, favourites, recent and local models. The list works offline and is refreshed from [models.dev](https://models.dev) (MIT) at most once a day, when you open it.
- **Local models** finds, tests, downloads and removes GGUF files. Set `JARVIS_MODELS_DIRS` to limit the search to certain folders.
- **Answers** sets how long models think, the temperature and the reply limit. Every level leaves room for the answer. **Short** is quicker and can slip in logic and counting.
- **Appearance** has four themes, accents, text size, spacing and motion for this device. Animations also stop when Windows reduces motion.
- **Usage** shows requests and tokens of cloud models by day. **Data** exports or deletes chats. **About** links to `/doctor`, a health check with a report you can copy.
- **Dialogs** – model picker, rename chat, new project, connect plugin, and a shared delete/remove confirmation dialog.

Every clickable control carries a `data-action` key registered in `public/actions.js`, so the button audit and the end-to-end test cover the same action names.

## Data storage

Settings and chat history are stored in JSON files in `data/` or `JARVIS_DATA_DIR`. Jarvis writes each update to a temporary file before replacing the previous copy.

| Path | Contents |
| --- | --- |
| `data/settings.json` | Local base URL, selected model, active model (local endpoint, cloud, GGUF, Codex agent or account), temperature, max tokens, accent and user name. |
| `data/chats/<uuid>.json` | One file per chat: id, title, optional project id, timestamps and messages. Partial replies cut short by Stop are kept with `"stopped": true`. |
| `data/assistant-chats/`, `data/assistants.json` | Assistant history and profiles. |
| `data/models/` | Downloaded GGUF files. |
| `data/workspace/`, `data/screenshots/`, `data/previews/` | Files and screenshots persist independently of chat deletion. |
| `data/goals.json`, `data/tools-state.json` | Goals and built-in tool preferences. |
| `data/linked-apps.json` | Linked service names and IDs. The Codex CLI manages authorization. |
| `data/schedules.sqlite` | Scheduled tasks, run history and unread status. |
| `data/voice/` | Speech recognition program and model that you added. |
| `data/secrets/browser-signins.json` | Saved website sessions, encrypted by the operating system. |
| `data/generated/` | Image gallery. Files persist after chat deletion. |
| `data/accounts.json`, `data/account-secrets.json` | Provider metadata and separately encrypted credentials. |
| `data/projects.json` | Project list. |
| `data/plugins-state.json` | Per-plugin enabled flag. Defaults enable `github`, `context7` and `hugging-face`. |
| `data/cloud-models.json` | Cloud connection metadata (name, base URL, model id). No keys here. |
| `data/secrets.json` | Encrypted API keys for cloud connections, keyed by connection id. Created with owner-only permissions (`0600`) where supported. Keys are never returned by the settings API, never rendered back into the UI and never logged. |

Rotating or deleting a cloud connection also removes its key from `data/secrets.json`. Delete the `data/` folder to reset Jarvis completely.

## Project layout

```text
main.cjs                 Electron main process (one window, server start, permissions, downloads)
background.cjs           Tray, closing the window and freeing the GPU when idle
preload.cjs              contextBridge API for clipboard and download notifications
server/
  index.js               Express app, routes, SSE streaming endpoint, CSP headers
  store.js               Atomic JSON storage and validation
  upstream.js            OpenAI-compatible model listing, test and streaming client
  codex-agent.js         Optional Codex CLI integration and tool dispatch
  connected-apps.js      Linked action discovery, review and execution
  images.js              Image generation and local gallery
  schedules.js           Task storage and execution
  schedule-dates.js      Schedule text parsing and recurrence
  phone-access.js        Switch for other devices and Tailscale's connection state
  gateways.js            Paired messaging chats, approvals by code and deliveries
  gateway-adapters.js    Telegram, Discord, Slack, Signal and email connections
  gateway-tools.js       Tools a paired chat may request and how they are shown
  subagents.js           Background tasks, stages and retries
  code-jobs.js           Code changes and checks in a temporary copy
  skill-drafts.js        Skills proposed by the model for review
  chat-summary.js        Condensed history for long chats
  voice.js               Local speech recognition and audio decoding
  answers.js             Arithmetic, local clock and model identity
  requests.js            Local action and document requests
  workspace.js           File creation, revision and verification
  work.js                Local task passes, progress reviews and resumption
  project-files.js       Temporary folder access, search, review, edits and undo
  export-patch.js        Generate and replay a unified patch in a local worker
  project-preview.js     Offline desktop and phone previews with repeatable browser checks
  project-app.js         Temporary project servers and cleanup after browser and API checks
  project-sockets.js     Same-server WebSocket relay and ordered message checks
  project-tests.js       Approved project commands and streaming output
  terminal.js            Shell commands, risk notes and background programs
  documents.js           Document generation and attachment text extraction
  workbook.js            Excel sheets, cell types and cached formula values
  analysis.js            Table parsing, calculations and Excel export
  table-join.js          Match keys, report unmatched rows and check repeated keys
  browser.js             Website navigation and verified controls
  form-controls.js       Shared form actions and value checks in Chromium
  browser-sessions.js    Chat-specific pages, command parsing and expiration
  browser-signins.js     Encrypted website sessions that you sign in to yourself
  code-runner.js         QuickJS execution in a worker
  plugins.json           45-plugin catalog
public/
  index.html             Single-page shell (no inline styles/scripts)
  styles.css             Base styles, keyboard focus and responsive layout
  themes.css             Home layout, settings and chat controls
  app.js                 Page state, rendering, dialogs and event wiring
  chat.js                Conversation controls, streaming, attachments and download links
  analysis.js            Report tables, charts and downloads
  join.js                Local table and worksheet selection
  browser.js             Site previews and browser controls in chat
  connected-apps.js      Connection manager and action forms
  schedules.js           Schedule editor and results
  agent.js               Agent Hub panels
  background.js          Background settings
  voice.js               Recording a message and reading replies aloud
  providers.js           GGUF catalog and account controls
  assistants.js          Assistant profiles and conversation lists
  commands.js            Slash commands, goals, debug panel and built-in tools
  actions.js             Action registry used by every button
  ui.js                  Safe DOM/button helpers
  markdown.js            marked + DOMPurify rendering and code Copy buttons
  orb.js                 Unchanged golden-globe canvas animation
  app-icons/             45 original letter icons, plugin.svg and sources.json
  favicon.svg            App icon
test/storage.test.js     Concurrent chat changes and failed file deletion
test/buttons.test.js     Static button/action audit + Playwright Electron test
```

`public/orb.js` is the original Jarvis globe animation, preserved byte-for-byte under the project MIT license. The source release uses letter icons for the 45 plugins.

## Security and rendering

- Strict Content Security Policy: `default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:` plus `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'` and `form-action 'self'`. There are no inline scripts, inline style attributes or inline event handlers.
- Electron runs with `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true`; external links open in the system browser; new windows and webviews are denied.
- Markdown is rendered with `marked` and sanitised with DOMPurify. Remote images, raw HTML buttons/forms, SVG, styles and scripts are forbidden. Code blocks are wrapped with a Copy button that uses the Electron clipboard bridge.
- Chat streaming uses a same-origin `POST /api/chat/:id/stream` SSE endpoint. Upstream API keys stay in the main/server process.
- Domain states such as a stopped local model, an empty model list or a failed connection test return HTTP 200 with `{ "error": "..." }` (or an SSE `error` event) so Chromium does not log expected network failures.

## Tests

`npm test` runs one test file at a time to keep the Windows and Electron fixtures from competing for focus. Individual tests still exercise simultaneous background tasks.

`test/agent.test.js` runs as part of `npm test`. It uses temporary profiles, local HTTP and stdio servers, a browser, and a real local Node program. It simulates external messaging, cloud model responses and Docker invocation. It needs no connected accounts. Use `npm run test:muse` separately to exercise a locally installed Muse Glimmer model on the GPU.

`test/background.test.js` opens a real Electron window to check the tray, closing and quitting. `test/code-jobs.test.js`, `test/terminal.test.js` and `test/browser-account.test.js` run real programs and synthetic websites in temporary folders. `test/remote-access.test.js` checks the switch for other devices, pairing behind a proxy and the Devices panel. `test/phone-files.test.js` checks file limits, trusted hosts, voice decoding and approvals. `test/voice.test.js` uses a stand-in for the speech engine. `test/chat-summary.test.js` checks what is condensed and that it stays with one model.

Run `node qa/task-batch.js` to exercise 16 jobs with three stages each against a local test provider. It checks the four-worker limit, injects four outages and verifies that the correct result reaches each job without repeating successful stages.

If you have the Hermes Agent CLI installed, run `node qa/compare-hermes.js` for a narrow recovery comparison. Both clients use temporary profiles and the same local test provider. The first request returns HTTP 503 and the second returns a scripted answer. This measures request recovery only. It cannot establish which system gives better answers or completes more real tasks.

The [earlier rematch on 20 tasks](qa/rematch-comparison.md) used Hermes Agent v1.1.0. Hermes won [two previous rounds on eight tasks](qa/final-comparison.md) by one task each. Different versions and task sets cannot be combined into a single ranking. Read the [inference notes](qa/speed.md) for separate model measurements.

See the [live Jarvis and Hermes comparison](qa/comparison.md) for the six tasks, scores, timings and limitations. To repeat the paired run, use `node qa/real-world.js --reuse-profile --check-memory`. It requires the Hermes CLI and a GPU with room for Muse Glimmer. Both clients use one local model with deterministic sampling, identical instructions and separate copies of the same fictional files. The test caps the context at 65,536 tokens without changing your app settings. The adapter exposes file reads and writes for the task files only. Each task allows 180 seconds including client startup, up to 16 requests and up to 1,536 generated tokens per request. A full pass requires the correct file, an unchanged source, no extra files, successful completion and actual tool calls. Generated code is checked in QuickJS.

The comparison enables automatic planning for Jarvis. For its usual single-step mode run `node qa/real-world.js --reuse-profile --jarvis-only --direct`. Omit `--jarvis-only` to include Hermes. The `--reuse-profile` option keeps one temporary profile per client and starts each task with a fresh workspace and model context. Without it each task gets a new profile. The `--check-memory` option runs three additional Jarvis recall checks outside the comparison. Supply a case name such as `contacts` to run a subset.

`npm run test:muse` checks nine live chat replies and a two-stage background task. It needs a discoverable Muse Glimmer GGUF and free GPU memory for the model and context. The test uses a temporary profile with the default tools available, temperature zero and approval required. It checks a word problem and a correction, changes a project file between calculations, verifies an edit on disk, finds a random reference at the end of a long workspace file and denies a read in a separate chat. It also checks recall of a randomized label across chats and passes an arithmetic result to a second stage. Only local calculations, synthetic file reads and the test project edit can be approved.

The test reports load time, GPU layers, allocated context, free VRAM and measured reply speed when enough tokens are generated. It unloads the model and removes the temporary profile on exit. On Windows with Vulkan, Jarvis requests direct I/O when the model is larger than system RAM and its weights fit in free VRAM. The runtime checks for support.

```powershell
npm test
```

For an optional live check, `npm run test:deepseek` uses the installed OpenCode CLI with `opencode/deepseek-v4.1-flash-free`. It submits a fixed request for synthetic data from a temporary folder with tool use denied. Jarvis checks the arithmetic independently, creates and reopens a workbook, verifies the order of extracted PDF pages, and checks that citations point to the right pages across two selected PDFs with the same name. This check fails if the free provider is unavailable or its quota is exhausted. It does not switch providers, change your Jarvis model, or attach chat history or project files. The regular suite checks the same workflow with offline data.

`test/analysis.test.js` checks spreadsheet parsing, table joins, decimal arithmetic, export accuracy, optional model tool inputs, permission changes and isolation between models. The desktop test checks the join picker, chart controls and downloads with synthetic data.

`test/browser.test.js` checks navigation on synthetic pages, delayed and hidden text, field entry, approval changes, chat isolation, expiration and cleanup. The desktop test checks the browser preview and confirms that controls preserve unsent text and attachments.

`test/research.test.js` covers selecting passages from HTML and PDFs, matching quotations and figures to sources, retrying unsupported responses, interrupted downloads, cancellation, approvals and saved searches. It also reopens Word and PDF reports to check their contents and link targets. The desktop test checks the research command, citations, downloads and source controls.

`test/work.test.js` checks task continuation, restart and resumption, failed checks, evidence requirements, repeated writes, revoked permissions, task isolation, corrections during generation and review, cancellation and stalled work. The desktop test exercises the saved-goal button, clarification controls and updates from the task card and approval window.

`test/buttons.test.js` contains two layers:

1. **Static audit** – syntax-checks renderer and server modules, checks actions from every renderer file, then parses `public/index.html`, `actions.js`, `app.js`, `markdown.js` and `ui.js` and verifies that every button, role-button, tab, switch and menu item is wired to an action in `actions.js`, every registered action is used, every `ctx` helper is provided, the CSP has no inline allowances, all 47 `app-icons` files and 45 plugin entries are present, theme colours and 40px targets exist, and `orb.js` matches its approved hash.
2. **Playwright Electron test** – launches the real Electron app with an isolated temporary `JARVIS_DATA_DIR`, an ephemeral server port and a fake local OpenAI-compatible upstream. It clicks every visible button across Home, Plugins and Settings: collapses/expands the sidebar, creates/search chats, renames/deletes chats, creates projects, filters/searches plugins, toggles all 45 plugins off and back on, opens every Connect dialog, attaches/removes files, refreshes/tests/saves models, adds/uses/removes a cloud model, changes all accents, exports JSON, deletes all chats, streams a reply, copies a code block, stops a mid-stream reply and verifies the partial reply persists across reload. It also verifies the exact `Local model is not running - start it or choose another model in Settings` message, that all 47 copied icon files load, that the globe canvas keeps animating, and that the browser console stays free of errors/warnings (including CSP violations).

The Electron test also exercises assistant chat creation and streaming, goals, debug output, tool switches, GGUF selection and account selection after reload. It uses a local fake provider, a catalog fixture and temporary credentials. It does not contact live providers or run a real GGUF model.

`test/storage.test.js` changes and deletes conversations during generation, then checks the final saved data. It also simulates a locked file during bulk deletion.

`test/abilities.test.js` covers file conversion, code execution, interactive browsing with a simulated page, desktop action targeting, arithmetic, context clearing and simulated Codex responses. `test/search.test.js` also checks model changes, URL redirects and research followed by file creation.

The project tests use temporary code folders to check permission revocation, traversal, links, concurrent edits, rollback, real Node and npm runs, cancellation, command trust, output limits and model-requested batch changes. The desktop test checks native folder selection with a simulated picker, approval, edits, undo and disconnect.

`test/project-preview.test.js` runs synthetic local web projects through a browser. It covers form input, hidden results, missing assets, blocked network requests, cancellation, permissions and rerunning a broken button test after an edit. App tests also start real Node and npm servers, check API responses and redirects, verify shutdown and repair startup errors. The desktop test checks both preview editors and a phone screenshot.

On Windows, `test/desktop.test.js` opens a temporary test form to check button presses, text input, password filtering and refusal to act on changed controls.

The schedule, connected app and image tests cover recurrence, restarts, isolation between models, stale approvals, generated file validation and downloads. Automated tests use simulated cloud services.

## Decisions

- **UI without a build step** – plain HTML, CSS and ES modules served directly by Express keep startup fast and make every button statically auditable. `marked` and `dompurify` are served from `node_modules` through `/vendor/*` routes rather than copied into `public/`.
- **Electron shell + local Express server** – the server owns storage and upstream requests; the renderer only talks to same-origin `/api/*` routes, which keeps model API keys out of the browser context.
- **Plugin catalog** stores preferences separately from linked services, provider accounts and built-in tools.
- **Local-first data** – JSON files with atomic replace writes are easy to inspect, export and back up, and avoid native modules. `data/` is gitignored.
- **Secrets separation** – Cloud keys live in `data/secrets.json` and account credentials live in `data/account-secrets.json`. In cloud metadata, the settings response exposes only a boolean `hasKey`. Keys are never logged.
- **Domain errors as HTTP 200 payloads** – "local model down", empty model lists and failed connection tests are normal UI states. Returning them as 200 JSON or SSE error events avoids noisy Chromium network-console errors while validation errors still use 4xx statuses.
- **Markdown restrictions** – remote images and inline SVG/styles are stripped to respect CSP. Code blocks are enhanced with a Copy button through event delegation, so re-rendering a streaming reply never loses functionality.
- **Appearance** keeps the original animated golden globe on a black background.
