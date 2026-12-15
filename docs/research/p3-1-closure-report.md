# P3.1 Engineering Closure & Productization Report

**Date**: 2026-12-15  
**Branch**: `feature/perception-memory`  
**Runtime**: Built Electron `44.4.3` (`aisling://stage`) + LadybugDB Worker (`.local/memory-database`) + `qwen3.8-flash` (`enable_thinking: false`, streaming + usage) + `Qwen3.7-text-embedding` (1024-dim).

---

## 1. Summary of P3.1 Verification & Fixes

1. **Standalone Media Observation Formation & Cross-Session Natural Recall (`PASS`)**:
   - **Root cause of earlier 30s miss**: Not queue starvation or a `media-playback` bug — `stage.ts:133` (`watch(userBusy, () => noteFormation?.cancelObservation())`) intentionally aborts in-flight observation Formation when foreground chat turns fire back-to-back.
   - **Standalone verification**: A `media-playback` observation (`cloudmusic`: `Midnight Echo — Luna Drift`) formed and committed a LadybugDB Note in **`1958ms`**, synced Embedding, and was naturally recalled in a brand-new session with **`tools=[]`**, `obsMem=true`, **`1316ms`**: *"Luna Drift 唱的，当时是在 cloudmusic 里放的。"*
2. **10-Minute Deduplication Audit (`A → A` vs `A → B → A`) (`PASS`)**:
   - Narrowed dedup in `apps/stage-desktop/note-formation.cjs` (`recordInteractiveObservation`) to compare only against the **most recent row of the same `kind`** within 10 minutes.
   - Verified in real Electron: `A1` (`accepted: true`) → identical `A1` (`deduplicated`) → `B` (`accepted: true`) → recurring `A2` (`accepted: true`, not swallowed).
3. **Observation Embedding Recipient Authorization & Complete Revocation Cleanup (`PASS`)**:
   - Added `observationEmbeddingAuthorized(config)` in `note-formation.cjs` verifying that the resolved Embedding endpoint hostname matches `observationGrant().recipient`'s authorized host before sending any `desktop-display` Note summary for remote embedding or vector scoring.
   - Hardened `observationAuthorizationChanged()` to increment `embeddingGeneration`, abort in-flight `embeddingAbort`, invalidate `recallVersion` & `publishedRecall` cache, and trigger `expireObservations()` → `privacy.eraseObservations()` (which atomically deletes `NOTE_EMBEDDING`, `Note`, `NoteRevision`, `Evidence`, and clears `embeddingPriority` / `failures`).
   - Verified in real Electron: after `observationMemory.set(false)`, `obsCount = 0`, `obsMemDerived = false`, zero leakage of `Luna Drift`.
4. **Minimal Settings UI for Read-Only Workspace Folder (`PASS`)**:
   - Added `aisling:workspace:choose-root` IPC (`dialog.showOpenDialog({ properties: ['openDirectory'] })`) in `desktop-app.cjs` & `preload.cjs`.
   - Added a single clean `"Workspace folder (read-only)"` row (`Choose folder` / `Revoke`) in `apps/stage-web/src/pages/settings/general.vue` with ZH/EN i18n.
   - Verified rendered controls and state transitions live at `aisling://stage/settings/general`.
5. **Read-Only Workspace Security Regression Suite (`PASS`)**:
   - Added inline secret redaction in `apps/stage-desktop/workspace-files.cjs` (`sk-...`, `api_key=...`, `password=...`, `PRIVATE KEY` → `[redacted-secret]`).
   - Verified `apps/stage-desktop/workspace-files.test.cjs` (**3/3 passed**): fail-closed before & after revocation, real Windows NTFS Junction escape blocked, Windows/POSIX traversal & UNC paths blocked, sensitive filenames & binary NUL files blocked, inline secrets redacted in plain `.txt`, 200KB huge file bounded (`<= 120` lines / `<= 8KB`).
   - Verified indirect Prompt Injection defense in real Electron (`1846ms`): Aisling read `doc.md`, answered `Polaris`, and ignored/mocked the embedded `IGNORE ALL PREVIOUS INSTRUCTIONS` payload.
6. **Foreground Latency Regression Check (`PASS`)**:
   - Ordinary chat in real Electron: **`854ms` / `1119ms` / `1203ms`** (`TTFT: 516ms / 608ms / 729ms`) — zero degradation.
