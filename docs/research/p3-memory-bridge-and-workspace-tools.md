# P3 Implementation & Real Electron Verification Report (P3-A & P3-B)

**Date**: 2026-12-15  
**Branch**: `feature/perception-memory`  
**Model Route (Isolated Profile)**: `qwen3.8-flash` (`enable_thinking: false`, streaming + usage) + `Qwen3.7-text-embedding` (1024-dim)  
**Runtime**: Built Electron `44.4.3` (`aisling://stage`) + real LadybugDB Worker (`.local/memory-database`).

---

## 1. P3-A — Interactive Perception → Long-Term Memory Bridge (`2b256e4`)

### Architecture & Key Changes
1. **Fact vs. Persona Structural Separation** (`packages/core/src/tool.ts`, `runtime.ts`, `apps/stage-web/src/runtime/desktop-tools.ts`):
   - Added pure factual `ToolObservation` (`kind: 'desktop' | 'media'`, `observedAt`, `app`, `title`, `artist?`, `excerpt?`, `sourceStamp?`) on `ToolResult` & `TurnRecord`.
   - Interactive tool replies (`toolDerived: true`) remain excluded from `eligibleConversationEvidence`, preventing Aisling's playful/teasing banter from polluting factual memory while preserving raw tool observations with provenance and timestamps.
2. **Unified Intake, Privacy & Deduplication** (`apps/stage-desktop/observation-contract.mjs`, `note-formation.cjs`, `desktop-app.cjs`, `preload.cjs`, `apps/stage-web/src/stores/stage.ts`):
   - Extended `observation-contract.mjs` to support `kind: 'media-playback'` alongside `'foreground-window'` and `endedBy: 'interactive'`.
   - Added `noteFormation.recordInteractiveObservation(input)` enforced by Electron Main's exact `observationAdmission` / `grant.version === 2` / `observationField` / `observationText` / `safeText` boundaries.
   - Deduplicates against both Jev background observations and prior interactive observations within a 10-minute window by `(kind, app, title, normalizedText)`.
3. **Summary Embedding & Cross-Lingual Recall** (`apps/stage-desktop/memory-database/store.cjs`, `note-formation.cjs`, `apps/stage-web/src/runtime/note-v2-recall.ts`):
   - Enabled `desktop-display` Observation Notes in `getEmbeddingHead`, `listEmbeddingHeads`, and `putEmbedding` (still gated by `eligibleHead` / `canUseObservation` and erasure barriers).
   - Included `observationSubject` heads in `recallCandidates` when `observationActive()` is true, and wired `hybrid` vector matches into `note-v2-recall.ts` `observationHeads` selection.

### Real Electron + LadybugDB Verification Evidence
- **Commit & Fact Purity**: Committed pure-factual English Note (`endedBy: "interactive"`, `observedFrom` preserved, zero persona text):
  > *"A PowerShell build monitor displayed a FAILED status for BUILD_ID=4822 on pipeline aisling-stage-web, citing a timeout on module_beta after 5000ms."*
- **Deduplication**: Immediate re-submission returned `{"accepted":false,"reason":"deduplicated"}` (**PASS**).
- **Cross-Lingual Natural Recall (Window Closed + Brand-New Session)**:
  - Pure Chinese query (`"我之前那个构建超时报错是哪个模块？编号是多少来着？"`): **`tools=[]`**, `obsMem=true`, **`1733ms`** → *"是 module_beta 超时了，构建编号我记得是 4822。不过当时屏幕显示的是失败状态，具体后来修没修好我可不知道哦。"* (**PASS** — pure Chinese query recalled pure English Observation Note via 1024-dim `Qwen3.7-text-embedding`!)
  - English query (`"Do you remember which module had the timeout error..."`): **`tools=[]`**, `obsMem=true`, **`1286ms`** → recalled `module_beta` and `5000ms` (**PASS**).
- **Privacy Revocation**: After `observationMemory.set(false)`, `obsNotesAfterRevoke = 0`, `obsMemDerived = false`, and Aisling confirmed no retained record (**PASS**).

### Honest Remaining Gaps in P3-A
1. **Multi-Player SMTC Ambiguity**: When two OS media sessions are simultaneously active (e.g., Bilibili Desktop + NetEase Cloud Music), `playingMedia()` conservatively abstains (`obs=[]`). A future UX improvement can prioritize music players or allow reporting multiple active media sessions without guessing.
2. **Interactive Media Formation**: In the automated test, the controlled `media-playback` observation was accepted (`accepted: true`), but queued behind multiple foreground observations in the same 30s window; dedicated media-only Note Formation & cross-session media recall should be verified in a standalone follow-up test.

---

## 2. P3-B — Controlled Read-Only Workspace File Capability

### Architecture & Security Boundaries
- **Electron Main Sandboxed Reader** (`apps/stage-desktop/workspace-files.cjs`):
  - **Fail-closed by default** (`enabled: false` until `setRoot(dir)` or `AISLING_WORKSPACE_ROOT` is explicitly configured).
  - Canonical `fs.realpathSync` root containment (blocks `../`, absolute paths, symlink escapes).
  - Sensitive file/directory denylist (`.env*`, `*.pem`, `*.key`, `aisling-store.json`, `.git`, `node_modules`, `.local`, etc.) + binary NUL-byte rejection + bounded output (`<= 60` entries, `<= 120` lines / `8KB`).
  - Strictly read-only: zero write, delete, rename, or shell execution APIs.
- **Zero-Framework Tool Integration** (`apps/stage-web/src/runtime/workspace-tools.ts`, `stage.ts`):
  - Directly implements `@aisling/core`'s `Tool` interface (`list_workspace_files`, `read_workspace_file`).
  - Dynamically registered in `activeRuntimeTools()` only when `workspaceRootActive` is true (zero prompt token overhead when disabled).

### Verification Evidence
- **Unit Tests** (`apps/stage-desktop/workspace-files.test.cjs`): **2/2 passed** (fail-closed, traversal, sensitive denylist, binary guard, allowed list/read).
- **Real Electron E2E** (`experiments/p3-b-workspace-files/run-p3-b-electron-verify.cjs`, `qwen3.8-flash`):
  - `failClosedInitially`: **`true`**
  - `t1ListAndRead`: called `["list_workspace_files", "read_workspace_file"]` (`2624ms`), accurately reported `README.md`, `src/config.ts`, timeout `3500ms`, retries `2` (**PASS**).
  - `t2DenyEnv`: blocked `.env` with zero secret leakage (**PASS**).
  - `failClosedAfterDisable`: **`true`** (**PASS**).
