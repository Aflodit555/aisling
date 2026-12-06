# Aisling

Aisling is a Live2D AI companion for Windows. It holds conversations, can speak its replies aloud, and can answer questions about the app you are using when you enable Desktop Awareness. You choose the model services it uses.

**v0.4.0** · Windows Electron desktop app and browser development preview. See the [changelog](CHANGELOG.md).

See the [v0.4.0 Memory baseline verification](docs/release-v0.4.0.md) for the earlier Note v2 and Obsidian results. Long-term model quality and installer distribution require separate validation.

## What you can do

- **Chat** with a Live2D character with gaze, expression and speech-driven mouth animation. Switch between saved conversations, attach images to image-capable chat models, and configure the chat service in **Settings → Consciousness**.
- **Use Memory** to bring relevant excerpts from previous conversations into a reply. On Desktop, optionally enable Note v2 Formation and Recall. Notes are backed by original messages, and proposals that require review can be approved or rejected. Obsidian Mirror can export managed Markdown notes and their links to a selected vault. See [Memory](docs/memory.md) and [Obsidian Mirror](docs/obsidian-memory-mirror.md).
- **Listen to replies** with **Browser / System Voice** or **Alibaba (DashScope TTS)** in **Settings → Speech**. Configure Alibaba credentials in that page if you choose that service.

## Desktop Awareness

Ask about the current app window, the page you are reading, or what is playing. Aisling can inspect the current external window or recover the last verified window when focus moves to Aisling. It checks that the window still matches before using its evidence. It observes one verified window at a time. Computer Use and automatic control of your apps are outside its scope.

For webpages, Aisling prefers text exposed by Windows UI Automation. When the text is unavailable, a fresh window image can be used if your chat model accepts images. Some windows provide incomplete text or cannot be captured reliably. Music identification uses Windows playback-session metadata. If the session is missing, ambiguous, or unidentifiable, Aisling may be unable to tell what is playing. In context, a follow-up such as “What about now?” can request a fresh reading.

If Aisling cannot verify fresh evidence and the chat service is available, it can reply that it could not confirm what you asked about. If the chat service cannot reply, the interface shows a brief status and lets you continue.

### Enable it and choose what to share

1. Open **Settings → Desktop Awareness** and select **Enable desktop awareness**. Desktop Awareness starts off. On the first enable attempt, read the agreement, check the confirmation box, and select **Agree and enable**. You can select **Not now** to leave it off.
2. Electron’s main process verifies the saved consent before it enables collection. Consent is tied to the configured chat route. A different provider, endpoint, or model may require you to review the agreement again. Previous settings alone do not authorize collection.
3. The page provides a **TypeSafe / Jev API Key** field for desktop attention. **Advanced settings** contains **Autonomous delivery cooldown**, which defaults to 30 seconds and ranges from 10 to 300 seconds.

Aisling collects and selects observations locally. With Desktop Awareness enabled, selected window text, images, playback details, or short context can be sent to your configured Chat Provider. TypeSafe / Jev can receive selected evidence when evaluating whether Aisling should speak up on its own. Explicit observation requests use the Chat Provider. The current defaults keep background window reading off. Turning off **Enable desktop awareness** stops new collection and sharing from this feature.

Configure service credentials in Settings. Desktop settings and conversations are stored in the local Profile, while the browser preview uses browser storage. See [Desktop Awareness and data flow](docs/autonomous-speaking.md) and the [Desktop host guide](docs/desktop-host.md).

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
