# Aisling

Aisling is a Live2D AI companion for Windows. It holds streaming conversations, can speak its replies aloud, remembers conversations and shared desktop/media experiences, and can inspect your active window, playing media, or an explicitly authorized read-only workspace folder when enabled. You choose the model services it uses.

**v0.4.1** · Windows Electron desktop app and browser development preview. See the [changelog](CHANGELOG.md).

See the [v0.4.0 Memory baseline verification](docs/release-v0.4.0.md) for the earlier Note v2 and Obsidian results, and `docs/research/` for v0.4.1 perception, latency, memory recall, and workspace verification records. Long-term model quality and installer distribution require separate validation.

## What you can do

- **Chat** with a Live2D character with gaze, expression, speech-driven mouth animation, and streaming responses. Switch between saved conversations, attach images to image-capable chat models, and configure the chat service in **Settings → Consciousness**. Verified DashScope / Alibaba MaaS routes use non-thinking streaming defaults and report streamed token usage.
- **Use Memory & Experiential Recall** in **Settings → Memory**. Turning on **Memory** enables Note v2 formation and recall backed by LadybugDB and original evidence. Optionally authorize **Observation memory** (with an explicit consent dialog) so factual desktop and media observations can be deduplicated, embedded (on same-host verified routes), and recalled naturally across sessions and languages. Revoking **Observation memory** immediately stops collection and erases stored observation notes and embeddings. **Obsidian mirror** exports managed Markdown notes and links to a selected vault, and **Advanced** houses Embedding Model settings. See [Memory](docs/memory.md) and [Obsidian Mirror](docs/obsidian-memory-mirror.md).
- **Listen to replies** with **Browser / System Voice** or **Alibaba (DashScope TTS)** in **Settings → Speech**. Configure Alibaba credentials in that page if you choose that service.

## Desktop Awareness & Controlled Read-Only Workspace

Aisling uses a unified Tool Calling pipeline (`inspect_desktop`, `get_playing_media`) for interactive environment questions while preserving **TypeSafe / Jev** 1Hz background perception and shared `SituationWorkingState` context:

- **On-demand Desktop & Webpage Perception**: `inspect_desktop` uses text-first UI Automation (reusing fresh 1Hz snapshots when available) and captures a fresh window JPEG only when visual appearance is needed or UIA text is unavailable (on image-capable chat routes). Historical live replies are structurally marked stale so state-change follow-ups fetch fresh evidence instead of guessing from earlier turns.
- **Live Media Perception**: `get_playing_media` reads fresh Windows playback-session metadata on each request. If no session is playing or multiple sessions are ambiguous, Aisling reports that playback could not be confirmed rather than guessing.
- **Controlled Read-Only Workspace Files (Optional)**: In **Settings → Desktop Awareness**, you can explicitly choose a local **Workspace folder (read-only)** (off / fail-closed by default) or revoke it at any time. When enabled, `list_workspace_files` and `read_workspace_file` run inside Electron’s main process with canonical path & junction containment, sensitive filename and inline secret redaction, binary guards, and strict size/line bounds.
- **Explicit Scope Boundaries**: File writing, deletion, command execution, GUI automation, and general Computer Use are **not** implemented.

### Enable it and choose what to share

1. Open **Settings → Desktop Awareness** and select **Enable desktop awareness**. Desktop Awareness starts off. On the first enable attempt, read the agreement, check the confirmation box, and select **Agree and enable**. You can select **Not now** to leave it off.
2. Electron’s main process verifies saved consent before enabling collection. Consent is bound to the configured chat route (`redirect: 'error'` is enforced on desktop evidence requests). Changing provider, endpoint, or model requires re-reviewing consent.
3. The page provides a **TypeSafe / Jev API Key** field for background attention, **Advanced settings** for **Autonomous delivery cooldown** (default 30s, range 10–300s), and the optional **Workspace folder (read-only)** selector and revoke control.

Aisling collects and filters observations locally. Turning off **Enable desktop awareness** stops new collection and sharing immediately. See [Desktop Awareness and data flow](docs/autonomous-speaking.md) and the [Desktop host guide](docs/desktop-host.md).

## Run from source

Use Node.js 22.12 or later and the pnpm version pinned in [package.json](package.json). Desktop native collection also requires Windows, CMake 3.25+, MSVC with C++23 support, and the Windows SDK.

```powershell
git submodule update --init
pnpm install --frozen-lockfile
cmake -S external/kernel_c -B external/kernel_c/build
cmake --build external/kernel_c/build --config Release
```

Normal Desktop startup requires a prepared unified Profile and a prepared Memory Worker. Read the [Desktop setup guide](docs/desktop-host.md#启动与构建) before launching. This distribution runs from a source checkout.

| Command | What it runs |
| --- | --- |
| `pnpm dev:desktop` | Windows Desktop with a local Vite development server. `pnpm start` uses this same route. |
| `pnpm start:desktop` | Builds the renderer and opens the same Desktop app without Vite. |
| `pnpm dev` | Browser preview at `http://localhost:5174`. Native desktop observation and the Desktop Note database require Electron. |

## Develop and verify

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm test:desktop
```

`pnpm test` runs Core and Stage tests. `pnpm test:desktop` requires the prepared Worker and creates an isolated Worker copy for the Desktop and history tests. See the [documentation index](docs/README.md) for setup, verification and architecture notes.

Aisling is built with Vue, Vite, Electron and a framework-independent TypeScript runtime. Live2D, Windows native collection and a local LadybugDB Worker support the desktop experience. [AIRI](https://github.com/moeru-ai/airi) is an engineering reference for the independent Aisling project.
