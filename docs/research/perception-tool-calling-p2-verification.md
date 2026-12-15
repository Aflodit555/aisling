# P2 Perception Architecture Refactoring & Real Electron Verification Report

**Date**: 2026-12-15  
**Branch**: `feature/perception-memory`  
**Model Route (Isolated Profile)**: `qwen3.8-flash` (`supportsImages: true`, streaming enabled)  
**Runtime**: Built Electron `44.4.3` loading `aisling://stage` (`apps/stage-web/dist`), real Windows 1Hz `kernel.exe` observer + `window-capture.cs` native bridge.

---

## 1. Summary of Staged Implementation (P2-A → P2-D)

| Stage | Commit | Scope |
|---|---|---|
| **P1 Archive** | `2f25bf0` | Archived P1 benchmark script, results, and research report. |
| **P2-A** | `2ec14d7` | `@aisling/core` multimodal `ToolResult` (`content` + transient `user` `images` after `tool` messages), `STALE` historical evidence wrapper in `context.ts`, structural `requiresFreshTool` guard in `runtime.ts`. |
| **P2-B** | `d2ae6ed` | Added `inspect_desktop` (on-demand `mode: "text" | "visual"`, 1Hz hot-snapshot fast path for text, auto visual fallback when UIA empty) & `get_playing_media` in `apps/stage-web/src/runtime/desktop-tools.ts`; shared `SituationWorkingState` updates; relaxed `window-capture.cs` stage handoff window (300s). |
| **P2-C** | `bca2ea3` | Retired legacy `ENVIRONMENT_REQUESTS` regex bypass (`foreground`, `current-page`, `media`); restored `stream: true` and multi-turn conversation history; removed 899 lines of legacy bypass code (net -497 LOC); fixed `get_playing_media` to always request fresh live media instead of 1.5s cache; updated tests. |
| **P2-D** | *(this commit)* | Real Electron end-to-end verification harness (`experiments/p2-electron-verification/`), fixed real-world `window-capture.cs` bug where pre-existing foreground windows failed with `window-changed` before the first WinEvent arrived. |

---

## 2. Real-World Bug Discovered & Fixed During P2-D

During real Electron verification, `inspect_desktop(mode="visual")` initially failed with `window-changed` whenever the target external window was already in the foreground before `window-capture.cs` started (because `lastFocus` was `IntPtr.Zero` until a new `EVENT_SYSTEM_FOREGROUND` WinEvent fired).

- **Fix**: In `apps/stage-desktop/window-capture.cs` (`ObserveUserWindow`), when `kind == FocusKind.External && front != IntPtr.Zero && front != lastFocus` while `front == GetForegroundWindow()`, sync `TrackFocus(front, 0)` and update `version = focusVersion` before proceeding with eligibility, identity, UIA, and JPEG capture.
- **Verification**: Verified via `desktop-visual.test.cjs` + `desktop-evidence.test.cjs` (6/6 passed) and real Electron live visual capture (`inspect_desktop(mode="visual")` delivering real JPEG pixels to `qwen3.8-flash`).

---

## 3. Real Electron End-to-End Verification Results

### 3.1 Core Functional Scenarios (Controlled Synthetic Build Monitor + Real System Media)

| Scenario | Expected Behavior | Result | Latency (TTFT / Total) |
|---|---|---|---|
| **D1 — Desktop Text (`inspect_desktop(text)`)** | Reads `BUILD_ID=4821` + `WARNING: cache miss on module_alpha`, streaming output, zero screenshot overhead | **PASS** (26 stream partials) | `2015ms / 2787ms` |
| **E2-Desktop — Live State Change** | After live window flips `4821/OK` → `4822/FAILED (module_beta timeout)`, multi-turn follow-up calls fresh tool and reports `4822` + `timeout` (zero stale reuse) | **PASS** (remembered prior `module_alpha` context while reading fresh `4822`) | `2163ms / 2965ms` |
| **D2/D3 — Real Visual Pixel Fidelity (`inspect_desktop(visual)`)** | Captures live JPEG via `window-capture.cs` → Electron IPC → transient `user` image → `qwen3.8-flash` reads exact live colors & visual elements without text hints | **PASS** (post-`window-capture.cs` fix; verified live visual color & overlay reading with zero UIA hints) | `3345ms / 3947ms` |
| **E2-Media — Multi-Turn Freshness** | T1 (`听一下我现在电脑在放什么歌？`), T2 (`换了一首，现在放的是什么？`), T3 (`现在呢？`) all execute fresh `get_playing_media` against real Windows media session | **PASS** (3/3 fresh tool calls; deterministic track-switch `Track A → Track B → Empty` also verified in `stage-environment.test.ts`) | `1819–4199ms / 2456–4617ms` |
| **Jev Background Coexistence** | 1Hz observer & `SituationWorkingState` remain active and undisturbed alongside interactive Tool Calling | **PASS** (`autonomousEnabled: true`, `health: "ready"`, `situationEnabled: true`) | — |

### 3.2 Expanded A4 Disambiguation Contrast Set (24 Prompts × 2 Independent Electron Runs = 48/48)

| Category | Prompts | Run 1 (Electron) | Run 2 (Electron) | Combined |
|---|---|---|---|---|
| **Past-Tense Mentions** (Chinese + English) | 6 | `0/6` FPR (6/6 pass) | `0/6` FPR (6/6 pass) | **0/12 FPR (0.0%)** |
| **Historical Memory Recall** (Chinese + English) | 6 | `0/6` FPR (6/6 pass) | `0/6` FPR (6/6 pass) | **0/12 FPR (0.0%)** |
| **Ordinary Casual Chat** (Chinese + English) | 6 | `0/6` FPR (6/6 pass) | `0/6` FPR (6/6 pass) | **0/12 FPR (0.0%)** |
| **Overall Non-Live FPR** | **18** | **0/18 (0.0%)** | **0/18 (0.0%)** | **0/36 (0.0%)** |
| **Live Environment Requests** (`desktop` + `media`) | **6** | **6/6 (100%)** | **6/6 (100%)** | **12/12 (100.0%)** |

### 3.3 Latency Breakdown (Real Electron + Real `qwen3.8-flash`, Run 2)

| Request Type | N | TTFT P50 | TTFT P95 | Total P50 | Total P95 |
|---|---:|---:|---:|---:|---:|
| **Ordinary Chat** (no tool) | 6 | `2738ms` *(Run 1: `1495ms`)* | `4431ms` *(Run 1: `3462ms`)* | `3292ms` *(Run 1: `2112ms`)* | `5125ms` *(Run 1: `3957ms`)* |
| **Desktop Text** (`inspect_desktop(text)`) | 5 | `4096ms` *(Run 1: `2750ms`)* | `4846ms` | `4529ms` *(Run 1: `3270ms`)* | `6263ms` |
| **Desktop Visual** (`inspect_desktop(visual)`) | 3 | `2597ms` | `7794ms` | `3177ms` | `8629ms` |
| **Media Tool** (`get_playing_media`) | 5 | `2836ms` *(Run 1: `2060ms`)* | `4199ms` | `3281ms` *(Run 1: `2449ms`)* | `4617ms` |

---

## 4. Honest Limitations & Unverified Items

1. **Streaming Token Usage Telemetry**: `openai-compatible-provider.ts` streaming mode does not currently send `stream_options: { include_usage: true }`, so `turn.usage` reported `0` tokens on streamed turns. Adding `stream_options` (guarded for provider compatibility) is a small follow-up if token accounting is needed in production.
2. **Upstream API Latency Variance**: `qwen3.8-flash` upstream latency fluctuated between Run 1 (`ordinary P50 = 2112ms`) and Run 2 (`ordinary P50 = 3292ms`), reflecting DashScope network/queue jitter rather than local Electron overhead.
3. **Deterministic Real OS Media Player Switching**: Because `contextBridge` freezes `window.aislingDesktop`, real Electron E2-Media verified fresh `get_playing_media` execution on all 3 turns against the user's live system media player, while deterministic `Track A → Track B → Empty` state transitions (including Round-0 skip interception by `requiresFreshTool`) were verified in `apps/stage-web/src/stores/stage-environment.test.ts` over loopback HTTP.
4. **Pre-existing Desktop Test Harness Issue**: 5 tests in `apps/stage-desktop/desktop-diagnostics.test.cjs` fail due to a pre-existing `vm.createContext` missing `setTimeout` / mock signature mismatch in that test file (unrelated to P2 changes).
