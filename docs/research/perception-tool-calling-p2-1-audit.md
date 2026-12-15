# P2.1 Performance Audit, Real Media Verification & Engineering Closure

**Date**: 2026-12-15  
**Branch**: `feature/perception-memory`  
**Model Route (Isolated Profile)**: `qwen3.8-flash` (`supportsImages: true`, streaming + `stream_options.include_usage`)  
**Runtime**: Built Electron `44.4.3` (`aisling://stage`) + real Windows `kernel.exe` / `window-capture.cs` + real NetEase Cloud Music (`cloudmusic.exe`).

---

## 1. Segmented Latency Audit & Root-Cause Fix

### Root Cause Found by Real Measurement
Before P2.1, `userTextEnableThinking` in `apps/stage-web/src/runtime/provider-factory.ts` only returned `false` for `qwen3.7-flash` on `*.cn-beijing.maas.aliyuncs.com`, omitting `qwen3.8-flash`. Segmented streaming telemetry in real Electron proved that omitting `enable_thinking: false` caused `qwen3.8-flash` to emit **118–458 chars of hidden `reasoning_content`** on every ordinary chat turn, adding **+657ms to TTFT P50** and **+857ms to Total P50** (and 2–3× output tokens).

### Before vs. After (Real Electron `aisling://stage`, `qwen3.8-flash`)

| Metric | Before Fix (`enable_thinking` omitted) | After Fix (`enable_thinking: false`) | Delta |
|---|---:|---:|---:|
| Ordinary Chat `reasoningChars` | `118–458` | **`0`** | `-100%` |
| Ordinary Chat `headers → firstText` gap | `700ms` (`514ms → 1214ms`) | **`12ms`** (`553ms → 565ms`) | `-688ms` |
| **Ordinary Chat TTFT P50** | `1274ms` | **`625ms`** *(noThink batch: `528ms`)* | **-50.9%** |
| **Ordinary Chat Total P50** | `1927ms` *(P2-D Run 2: `3292ms`)* | **`1128ms`** *(noThink batch: `931ms`)* | **-41.5%** |
| **Desktop Text Tool (`inspect_desktop(text)`)** | `3270–4529ms` | **`1783ms`** *(1ms hot snapshot)* / **`2740ms`** *(209ms cold IPC)* | Under 3s |
| **Desktop Visual Tool (`inspect_desktop(visual)`, real JPEG)** | `3177ms` | **`2607ms`** *(172ms capture IPC, `img: true`)* | Under 3s |
| **Real Media Tool (`get_playing_media`)** | `2449–3281ms` | **`1662–2134ms`** *(77–146ms SMTC IPC)* | Under 3s |

### Confirmed Local Overhead Breakdown (Non-Bottlenecks)
- `preRuntime` (`stage.send` → `runtime.ingest`, incl. `localStorage` session save): `36–72ms` (P50 `49ms`)
- `Memory Recall + Prompt Compiler` (`getRecallEvidence` + `getNoteContext` + `assembleContext`): **`2–7ms` (P50 `2–4ms`)**
- Direct Electron IPC: `readDesktopContext` `86–140ms` (cached `1ms`), `observeDesktopWindow(text)` `41–142ms`, `observeDesktopWindow(visual, JPEG)` `166–248ms`.

---

## 2. Real Windows NetEase Cloud Music (`cloudmusic.exe`) End-to-End Test

Controlled via real Windows OS media keys (`VK_MEDIA_NEXT_TRACK` / `VK_MEDIA_PLAY_PAUSE`) and verified via live Windows SMTC (`readDesktopContext`) in the same multi-turn session:

| Turn | Real OS SMTC State | Tool Call & IPC | Total Latency & Tokens | Groundedness |
|---|---|---|---|---|
| **T1** (`听一下我现在电脑在放什么歌？`) | `cloudmusic`: `[Track A]` (live OS track & artist) | `get_playing_media` (`146ms`, `forced: false`) | `2134ms` (`4599 in / 53 out`) | **PASS** — accurately identified track & artist |
| **T2** (after `VK_MEDIA_NEXT_TRACK` → `换了一首，现在放的是什么？`) | `cloudmusic`: `[Track B]` (next live OS track & artist) | `get_playing_media` (`88ms`, `forced: false`) | `1662ms` (`4926 in / 49 out`) | **PASS** — accurately reported `[Track B]`, zero stale reuse of `[Track A]`, natural multi-turn continuity |
| **T3** (after `VK_MEDIA_PLAY_PAUSE` → `现在呢？`) | `[]` (paused/empty) | `get_playing_media` (`77ms`, `forced: false`) | `2090ms` (`4259 in / 52 out`) | **PASS** — accurately reported playback empty/stopped, zero hallucination |

Playback state was restored cleanly after T3.

---

## 3. `requiresFreshTool` / `detectRequiredFreshTool` Simplification Audit

- Removed multi-phrase synonym regex lists (`EXPLICIT_MEDIA_REFRESH_CUE`, `DESKTOP_REFRESH_CUE`) from `apps/stage-web/src/runtime/desktop-tools.ts`.
- Reduced `detectRequiredFreshTool` to two minimal structural guards (`PAST_TENSE_CUE`, `LIVE_RECHECK_CUE`) scoped strictly to the immediately preceding turn (`history.slice(-2)`).
- Real Electron telemetry recorded **`forced: false` on 100% of follow-up turns** (`Media T2`, `Media T3`, `desktop_visual`), confirming that the structural `STALE` wrapper in `packages/core/src/context.ts` already prevents stale reuse natively.

---

## 4. Desktop Diagnostics Baseline Proof & 20s Jev Contention Stress Test

- **Baseline Proof**: `git diff 54b8fbf..HEAD -- apps/stage-desktop/desktop-diagnostics.test.cjs apps/stage-desktop/desktop-app.cjs` is **empty**. Commit `54b8fbf` (pre-P0, pre-P2) modified `desktop-app.cjs` (+113/-14 lines, adding `setTimeout` in `recordObservationStage` and `noteFormation.authorizationChanged`/`resetObservation`) without updating the `vm.createContext` harness in `desktop-diagnostics.test.cjs`.
- **20s Jev 1Hz + Interactive Tool Coexistence**:
  - Duration: `19953ms`, **20/20 Jev ticks succeeded (`0` errors)**, `jevTick P50 = 83ms`, `P95 = 124ms`.
  - **6/6 concurrent interactive IPC calls succeeded**: `media_read` (`86–112ms`), `observe_text` (`41–49ms`), `observe_visual` with real JPEG (`hasFrame: true`, `168–198ms`).
  - Main process RSS delta: `+1.52 MB`; final observer health: `ready`.

---

## 5. Streaming Token Usage Telemetry

- Added `includeStreamUsage?: boolean` in `packages/core/src/providers/openai-compatible-provider.ts` (`stream_options: { include_usage: true }` + `chunk.usage` parsing in `readStream`), enabled in `provider-factory.ts` only for verified compatible routes (OpenAI, DashScope, Alibaba MaaS, PPIO).
- Accumulated multi-round tool-calling `usage` in `packages/core/src/runtime.ts`.
- Verified both in unit tests and live Electron (`inputTokens: 718–4926`, `outputTokens: 22–53`).

---

## 6. Readiness Verdict for P3

**Ready to enter P3.** All P2/P2.1 performance (<3s across all interaction types), real-world Windows desktop/visual/media fidelity, A4/E2 disambiguation, Jev coexistence, and telemetry criteria are empirically verified in the real built Electron runtime.
