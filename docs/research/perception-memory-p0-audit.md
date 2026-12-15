# Project Aisling v0.4.0 感知与记忆 P0 审计

2026-12-10 · 依据主线工作区 `3d43f98cea8076184f13850b7183042a2c69a11c`。审计以单用户 Windows Electron、已准备的统一 Profile 和本地 Memory Worker 为运行前提。本文用 **源码事实**、**实测**、**设计判断** 和 **待验证** 标明结论的依据。

**结论。** 桌面感知已经参与当下对话，也支持无发言的短期认识更新。桌面原始观察目前没有进入 Note 的正式通道。真正缺失的是独立于发言的观察准入、跨采样归并以及可撤销的来源引用。优先验证小批量、可追溯的结构化观察，遇到文本缺失时再附必要帧。现有 Note 继续存文本，复用其任务、版本与证据生命周期。

## 1. 基线与实际链路

工作区为 `D:/Project/demo/project_Aisling`，初始 `git status --short --branch` 仅显示 `## main...origin/main`，无暂存、修改或未跟踪文件。HEAD 提交说明为 `Require an explicitly configured Obsidian Vault`。根包与 App 包均声明 **0.4.0**，本地无 `v0.4*` 标签，`git describe` 为 `v0.3.9-33-g3d43f98`。`origin/main` 指本地跟踪引用。Kernel 的 gitlink 和已检出的子模块均为 `d52f57ff9bde3b24cad780dd0bb3a5384f758098`。 [版本](../../package.json#L1) · [发布基线](../release-v0.4.0.md)

```mermaid
flowchart TD
    subgraph Native["Windows 子进程"]
        K["kernel.cpp — UIA / 播放会话 / idle / mic"]
        W["window-capture.cs — 窗口身份 / UIA / PrintWindow"]
    end
    subgraph Main["Electron Main"]
        H["desktop-activity — 校验与归一"]
        E["desktop-visual / desktop-evidence — 绑定、短存、授权"]
        D["desktop-judge — Jev 请求与结果校验"]
        F["note-formation — 持久任务、授权、结算"]
        DB[("LadybugDB Worker — Note、修订、证据、边、向量")]
        P[("Profile — 会话文本、来源标记与任务")]
    end
    subgraph Renderer["Stage Renderer / Core"]
        A["autonomous.tick — 观察表、视觉差分、候选竞争"]
        S["Situation — 短期观察与认识"]
        G["stage.sendStimulus / collectEnvironment — 按目标取新样本"]
        R["Core — 即时 Chat / 自主交互策略"]
        T["stage.deliverTurn — 交付与 Formation 准入"]
        N["note-formation — 文本请求与校验"]
        Q["Raw Recall / Note v2 Recall — 重验与打包"]
        B["普通聊天 — web_search 工具"]
    end
    K -->|"stdin/stdout JSON"| H --> E
    W -->|"身份、文本、网格、JPEG"| E
    E -->|"受信 IPC"| A
    A -->|"本地采样，先于注意力"| S
    A -->|"候选引用，经 Main 复验"| D --> J["TypeSafe / Jev"]
    J -->|"Choice、评分、Box"| D -->|"选中且复验通过"| A
    E -->|"请求绑定 IPC"| G --> R
    A --> R
    S -->|"按指代与时效选择"| R
    R <-->|"文本／合格图片、decision、activityUpdate"| C["已授权 Chat Provider"]
    R -->|"复验后提交短期更新"| S
    R -->|"交付文本"| T --> P
    B <-->|"同源 relay，标题与摘要"| DDG["DuckDuckGo Lite"]
    R <-->|"同一 turn 的工具结果"| B
    T -->|"合格会话索引"| F
    F <-->|"prepare / submit，仅文本合同"| N
    N <-->|"形成与语义组织"| C
    P -->|"原文及摘要校验"| F -->|"事务与 Receipt"| DB
    DB --> Q
    P --> Q
    Q -->|"普通用户回合的预算余量"| R
```

图中的 IPC 受 Electron 主 Frame 与 Stage origin 限制。浏览器预览运行 Core、普通 Chat 和浏览器会话 Raw Recall，可使用网页搜索 relay。Windows 原生观察和 Note v2 Worker 经 Desktop 桥接。正式 Desktop 的统一 Profile 分支创建 `autonomous: true` 的 Note 服务。另有显式的旧 P0 Memory DB 测试/实验入口。旧 Reflection 仍有归档、迁移、擦除代码，其历史数据不作为统一 Profile 的运行时 Recall 输入。 [启动与授权](../../apps/stage-desktop/desktop-app.cjs#L698) · [IPC 许可](../../apps/stage-desktop/desktop-app.cjs#L797) · [Profile 验证](../../apps/stage-desktop/desktop-profile.cjs#L13) · [Reflection 退出记录](../release-v0.4.0.md#L9)

## 2. 感知如何影响今天和未来的交互

| 路径 | 现在的作用 | 留到以后使用的内容 |
| --- | --- | --- |
| 被动持续采样 | 新样本先进入 Main 的最近窗口登记、Renderer 观察表和启用的 Situation。它们先于 Jev。 | 进程内短存与去重状态，随窗口、采样间隔、权限、会话或重启淘汰。没有跨重启观察日志供 Formation 使用。 |
| 主动候选，含安静时的理解 | Jev 选中后，Chat 可以提出发言、延后和结构化 `activityUpdate`。通过回读才交付或提交更新。 | 短期 Situation；只有实际交付的发言写入会话。发言可附裁剪过的 `autonomousContext`，包含源类和观察/交付时间等。 |
| 用户主动问窗口、页面、媒体 | 由用户请求驱动，采请求之后的新样本，直接交给授权 Chat。最近活动类问法有本地 Situation 回答路径。 | 会话保存问答与来源标记。显式环境回合整体跳过常规 Formation，Raw Recall 排除这类标记。 |
| 普通对话使用 Situation、桌面来源历史或 Note | Core 按当前授权和预算组装上下文，可继续跟进刚才的活动。 | 派生 assistant 输出受 Formation/Raw 准入过滤。普通用户独立确认仍可成为其自身陈述的来源。 |
| 普通对话中的网络搜索 | 网页摘要进入当前工具循环。 | 原工具材料不进入 Note。最终回答缺少通用的工具派生标记，可能存为普通助手发言。当前合同仅允许助手单来源形成“发言”事件，无法为该网页事实提供原始证据。 |

**关键界限。** Jev 的 `NONE`、未选候选或派发被取消，均不会触发写 Note，也不会立刻把此前的本地观察从各缓存统一删除。数据仍按各自期限流转，模型选过的窗口也只有交付文本或短期状态可留存。已交付的旧观察问答可以在授权下进入同会话历史，和跨会话 Raw/Note 的准入不同。关闭采集会停止新采样并撤销短期能力，已保存的问答仍受会话删除规则管理。 [先记录再竞争](../../apps/stage-web/src/runtime/autonomous.ts#L544) · [选中与复验](../../apps/stage-web/src/runtime/autonomous.ts#L729) · [交付与来源标记](../../apps/stage-web/src/stores/stage.ts#L419) · [历史附带依据](../../packages/core/src/context.ts#L73) · [Core 历史筛选](../../packages/core/src/runtime.ts#L387) · [Raw 过滤](../../apps/stage-web/src/runtime/memory-recall.ts#L91)

**观察 Recall 的预留接口。** `historicalDesktopObservation` 目前是 Core 的提示词约定及测试注入字段。Core 根据 `NoteRecallContext.usesDesktop` 和可选 `getDesktopMemorySignal` 决定授权、取消与 `observationMemoryDerived` 标记。它不会从 JSON 里的标志自动发现来源。Stage 注册的 `prepareNoteV2Recall` 仍回读会话消息并返回普通文本 Note，没有提供 `usesDesktop` 或单独的 Memory lease。Core 测试覆盖了注入、撤销与后继历史隔离，尚无正式来源生产者和端到端路径。这个标记不能证明已有观察库。 [Core 接口与授权](../../packages/core/src/runtime.ts#L387) · [Recall 组装](../../packages/core/src/runtime.ts#L450) · [Stage 接线](../../apps/stage-web/src/stores/stage.ts#L149) · [测试注入](../../packages/core/src/runtime-recall.test.ts#L88) · [正式 Note 投影](../../apps/stage-web/src/runtime/note-v2-recall.ts#L165)

## 3. 表征、传输和释放

### 3.1 采集、绑定与当前网页

- **前台文本与媒体。** Windows Kernel 按请求读前台 HWND、进程/标题、可见 UIA 名称和播放会话。媒体来自 Windows 会话中 `Playing` 的标题、应用与艺术家，没有音频采样。麦克风活跃等元数据辅助时机判断。Main 校验序号和原生时钟、裁剪字段、计算空白归一的 SHA-256，保留最近样本。Renderer 正常约 1 秒一读，异常退避约 2 秒。媒体候选要求同一稳定身份连续两次，多个不同有效身份歧义拒选。UIA 文本和媒体身份均只说明系统报告的可见状态。 [Kernel](../../external/kernel_c/kernel.cpp#L50) · [归一与序号](../../apps/stage-desktop/desktop-activity.cjs#L18) · [轮询](../../apps/stage-web/src/runtime/autonomous.ts#L484) · [媒体身份](../../apps/stage-web/src/runtime/desktop-observations.ts#L38)
- **窗口图像。** PowerShell 启动 C# 助手，通过可见性、owner、标题、几何和窗口身份检查限制采集。自主视觉走 `PrintWindow`、低信息网格筛查、裁剪/尺寸上限与 JPEG 压缩。显式采集的失败处理有前台救援分支。 native Bitmap、Graphics、HDC 等在调用后释放。网格为 96×64×3（18,432 字节），每张 JPEG ≤400,000 字节，Main 原始帧仍在内存。可信来源附 `sourceStamp`、几何、序号、采集时间与 UIA 指纹，再经 IPC。前台视觉每约 2 秒检查，后台只轮询近期已识别窗口且默认关闭。 [Windows UIA 与用户请求](../../apps/stage-desktop/window-capture.cs#L170) · [取图与资源](../../apps/stage-desktop/window-capture.cs#L367) · [IPC 图像边界](../../apps/stage-desktop/desktop-visual.cjs#L69) · [绑定与留存](../../apps/stage-desktop/desktop-evidence.cjs#L122) · [后台轮询](../../apps/stage-web/src/runtime/autonomous.ts#L607)
- **当前网页。** 显式问“当前页面”时，C# 读取前台窗口（或 Aisling 获取焦点时验证的最近外部窗口）的可见 `Document` UIA 树。可读正文存在时优先用文本，不抓图。只有缺正文且允许视觉、Chat 支持图片时才尝试 JPEG。前台窗口问题可文字和图同传。图片在 Chat 中是原生附件，暂未接入上传图片使用的 Vision 描述 fallback。采集和回复受请求 ID、取消、授权与时限约束。当前页面路径提供可见内容，不提供 DOM、URL 身份验证或不可见内容。 [目标识别](../../apps/stage-web/src/runtime/interaction-preference.ts#L36) · [显式窗口采集](../../apps/stage-desktop/window-capture.cs#L209) · [Stage 证据绑定](../../apps/stage-web/src/stores/stage.ts#L455) · [上传图对照](../../apps/stage-web/src/stores/stage.ts#L719)
- **独立的网页搜索。** 普通 Chat 可调 `web_search`，同源 relay 请求 DuckDuckGo Lite 后解析前五条标题与文本摘要。工具结果回到当前模型请求，环境专用回合禁用工具，搜索通道不读取当前浏览器窗口。 [搜索 Provider](../../packages/core/src/providers/duckduckgo-lite-web-search-provider.ts#L3) · [搜索 Tool](../../packages/core/src/tools/web-search-tool.ts#L7) · [生产 relay](../../apps/stage-desktop/desktop-protocol.cjs#L55) · [工具循环](../../packages/core/src/runtime.ts#L584)

### 3.2 Jev、Chat 与 Quiet Cognition

- **Jev 输入及结果。** 经 Main 授权与来源回查的 1–4 个候选，最多两张 JPEG。候选数据可含当前窗口 UIA、最多两段短期早先 UIA、视觉变化、活动短上下文、采集时间，或媒体元数据。全局输入有麦克风活跃、空闲和互动偏好。注意力固定调用 `jev-1.14.0`，超时 2.4 秒。输出为选择（含 `NONE`）、`worthwhile`、所选候选的 `inclination`，及经存在性、置信度、边界和原帧身份检验的 Box。Choice 控制是否继续。当前 `worthwhile` 用于诊断，`inclination` 作为 Chat 提示。Box 只可能把一张已冻结 JPEG 投影为小图加局部图，且须节省面积与字节。时序双帧保留原帧，Box 无法跨帧。情绪另走 `jev-latest` 普通文本判断。 [Main 权限与 IPC](../../apps/stage-desktop/desktop-app.cjs#L996) · [证据与投影](../../apps/stage-desktop/desktop-evidence.cjs#L164) · [Jev 协议](../../apps/stage-desktop/desktop-judge.cjs#L71)
- **Chat 输入及用途。** 主动路径经过稳定候选、忙碌/人类交互间隔、限流、注意力授权、Jev 选择、Chat 发往当前收件方的授权以及首次回读。Core 用原始 UIA/媒体及可选图像、短期认识、候选短回复记录生成策略。模型完成后再次核对目标、时效与图像版本，才允许提交或发言。自主 turn 使用候选上下文，常规 Raw/Note 不参与。显式环境请求绕过 Jev、主动发言冷却和 Quiet 偏好，仍遵守 Desktop Awareness、收件方授权和新鲜度。Chat 的 `image_url` 直接携带 JPEG，视觉网格只作本地差分。 [主动预算与复验](../../apps/stage-web/src/runtime/autonomous.ts#L328) · [Core 策略](../../packages/core/src/runtime.ts#L721) · [显式回合](../../packages/core/src/runtime.ts#L649) · [图片线协议](../../packages/core/src/providers/openai-compatible-provider.ts#L85)
- **Quiet Cognition。** 已有正式接线，默认关。Quiet 偏好时仍可本地观察，只有 Quiet Cognition 开关及 Situation 可用时才可继续具备增益的主动理解。冷却期也可尝试有依据的 Situation 更新。两种情况仍经候选竞争、Jev、Chat 和回读，可提交 `activityUpdate` 而无需发言。没有单独模型或持久写入。 [默认策略](../../apps/stage-desktop/desktop-awareness-policy.json#L1) · [Stage 接线](../../apps/stage-web/src/stores/stage.ts#L231) · [无发言更新与交付](../../apps/stage-web/src/runtime/autonomous.ts#L391) · [竞争条件](../../apps/stage-web/src/runtime/autonomous.ts#L635)

### 3.3 暂存、Situation 与配置状态

| 位置 | 保留与淘汰 |
| --- | --- |
| Main `desktop-evidence` | 最近 3 个来源，按 15 秒窗口龄清理。每源最多 12 个短期文本项及 8 帧，帧保存最多约 12 秒，作为当前附件的帧需约 3.5 秒内。按访问裁剪，权限变化清空相应条目或失效 epoch。显式请求帧单独随该请求返回。 |
| Renderer `createVisualChanges` | 低分辨率网格基线和最近、前一稳定 JPEG。固定区域差异及连续稳定过滤，转换为模型附件时才解码字节。按 3.5 秒新鲜度、12 秒前帧窗口、换源/权限/缺包释放引用。冻结请求可在执行期间持有引用。 |
| Renderer `DesktopObservation` | 最多 32 条、8 个待处理机会。对象/候选 ID、内容版本、状态与最多两段早先证据，可选已发言短摘要。新机会 30 秒失效，孤立记录约 10 分钟清理，跨超过 30 秒的断采间隔断开连续性。图片不在记录内。 |
| Renderer Situation | 当前窗口、当前媒体、最多两个停放窗口（约 60 秒）。每个窗口范围有最新样本、至多两条早先观察、可绑定的用户纠正、带来源引用的事实/推断与 unknowns。采样新鲜度 30 秒，认识最长 10 分钟且受范围、版本和新鲜度限制。图像仅有采样与区域引用。切换/新建会话或关闭功能时重置。 |
| 本地 Profile | 会话写入文本、来源标记及可选短观察出处。诊断显式开启时写有限 JSONL 元数据、原因和耗时。诊断记录可用于测量和排错，无法重建观察正文或长期证据。 |

[Main 淘汰](../../apps/stage-desktop/desktop-evidence.cjs#L19) · [视觉缓存](../../apps/stage-web/src/runtime/desktop-visual.ts#L73) · [观察表](../../apps/stage-web/src/runtime/desktop-observations.ts#L3) · [Situation 类型、期限与更新](../../apps/stage-web/src/runtime/situation-working-state.ts#L7) · [诊断投影](../../apps/stage-desktop/desktop-app.cjs#L78)

**媒体边界有一处协议语义差异。** 当前检出的 Kernel 在没有匹配的 Playing 会话时省略 `media`，而 Host 把任何非数组值标为 `mediaUnavailable`。显式媒体问答先处理该标记，只有实际收到空数组才会走 `media-absent`。所以真实源码路径上的“没有播放”可能表现为“无法观察”。夹具的 `media: []` 可以通过，同时仍保留这个生产差异。观察聚合遇到缺字段也应记录为未知，不能据此断言音频停止。 [Kernel 返回值](../../external/kernel_c/kernel.cpp#L129) · [Host 归一](../../apps/stage-desktop/desktop-activity.cjs#L35) · [Stage 缺失分支](../../apps/stage-web/src/stores/stage.ts#L478)

源码默认 Desktop Awareness 关闭。开启且同意后，视觉、注意力、注意力图片、Situation 和策略回复历史按桌面默认策略开启，另受子权限和配置控制。后台与 Quiet Cognition 默认关。发送桌面证据要匹配 Chat 收件方，Jev 还要有可用 key。Memory 总开关默认开，Formation 与 Note Recall 子开关默认关。实测使用的本机统一 Profile 配置中 Awareness、Formation 关闭且 Note Recall 开启。该值来自配置字段读取，未启动真实桌面。 [默认值](../../packages/core/src/config.ts#L89) · [收件方绑定](../../apps/stage-web/src/stores/settings.ts#L37) · [Memory 子开关](../../apps/stage-web/src/config/local-storage-config-store.ts#L66)

## 4. Formation、Organization、Recall 与断层

| 环节 | 代码事实和可复用点 | 观察接入要处理的限制 |
| --- | --- | --- |
| 触发与任务 | 已交付且会话写入成功后，Stage 向 Main 报 1–2 个消息索引。显式环境回合整体跳过。其它回合可登记用户文本，助手端排除 `noteDerived` / `activityDerived`。Main 同事务式更新持久任务文件和进度游标，每 3 个交付单元成批，超预算换批，换会话时 flush。准备后由 Renderer 串行请求 Chat，Main 重建上下文并结算。 | 无观察收集对象、无独立观察游标和跨日聚合触发。持久文件约 2 MB 上限。不能从伪造的用户消息绕开来源合同。 |
| 来源与解析 | `EvidenceRef = {sessionId,messageIndex,digest}`，digest 为序列化会话消息的 SHA-256。同会话近邻和跨会话历史是有上限的辅助来源。Formation 的 E 标签映射角色、会话、位置、时间及文本，最多 12 源、6,000 证据字节、15,000 输入字节和 3 产物。引用须是原文子串，有当前来源，主体须可追溯。渲染和 Main 多次重新解析及回读。 | 没有观察来源种类、图像附件或可验证字段路径。若用图像，要另行验证图像索引、原帧来源、区域/分辨率、保留期限与发送前权限。当前 Core Chat 可传两张图，Formation 合同仍只构造文本。 |
| 可信度与授权 | `safeText`、工具/Note 溯源过滤、原文引用和 confirmed subject 共同约束。非 direct 或 pattern 需多个不同用户陈述与 uncertainty。纯助手只允许完整发言事件。更新、替代或撤回需要同范围明确控制语句，证据不足进入复核。 | 前台 UIA/媒体可直接支撑“当时显示了某值”，观察或图像推断无法支撑用户身份、行为、意图、熟练度。相邻帧、同一截图的裁剪、模型摘要和助手复述都不能累加为独立佐证。 |
| 写入与关系 | Note v2 有文本含义、主体、kind、basis、uncertainty、状态、事件时间、版本与独立 sources。Worker 有 `HAS_EVIDENCE`、`HAS_CONTEXT`、`NoteRevision`、操作 Receipt 与 `NOTE_LINK`。ADD、UPDATE、SUPERSEDE、RETRACT 分别受限，NOOP 可加证据。确定规则及可选语义组织都回查双方原始支持。边含版本、依据、方向与不确定性。 | 可复用版本/事务/关系框架。当前解析、状态判定和边授权深度依赖 `role=user` 和原句。近似词、Embedding、同应用或时间邻近只可帮助找候选。 |
| Recall 与 Embedding | Raw 检索其它会话，BM25 风格排序、分组保留修正，剔除派生标记。Note Recall 从 Main 权威快照读取，检查源和版本，可扩展少量关联及历史修订，再在剩余预算内择最多 3 条、2,000 字符。Embedding 是 Note 内容/主体/类型/状态/标签的文本投影，按模型、Note 版本、投影版本与内容哈希确认。索引与候选召回合并 BM25、元数据和可选向量。 | 观察历史独立授权、来源识别、显示时间及图片可用性尚缺投影。新增文本观察 Note 可继续用文本向量，首轮无需给原图做向量。任何观察内容进远程向量服务要有独立的授权决策。 |

[触发](../../apps/stage-web/src/stores/stage.ts#L419) · [批处理与游标](../../apps/stage-desktop/note-formation.cjs#L1009) · [输入合同](../../apps/stage-desktop/note-formation-contract.mjs#L33) · [Renderer 重验](../../apps/stage-web/src/runtime/note-formation.ts#L39) · [Main 重建](../../apps/stage-desktop/note-formation.cjs#L349) · [授权和排序](../../apps/stage-desktop/note-organization-v2.mjs#L65) · [Worker 表结构](../../apps/stage-desktop/memory-database/adapter.cjs#L67) · [候选融合](../../apps/stage-desktop/note-candidates.mjs#L4) · [Recall 回读](../../apps/stage-web/src/runtime/note-v2-recall.ts#L32)

**需补的可信边界。** `formation-evidence.ts` 的强派生检查集中在 Renderer 的正常路径。Main 的 `sourceMessageLookup` 和 Renderer 对已登记 ref 的 `resolve` 主要检查角色、文本、工具字段、`noteDerived` 与 digest，未逐项强制 `environmentRequested`、`activityDerived`、`visualDerived`、`observationMemoryDerived`。Main `delivered` 从索引重新生成 digest，因此在受信 Renderer 传来错误索引的情形，digest 只证明消息一致，不能代替证据准入。P1 应把权威的按来源准入与 Recall 重验归并到 Main，回归现有对话路径。类似地，一般工具结果和最终回答的来源标签要区分，禁止把外部内容加工后当成用户自述。 [消息回查](../../apps/stage-desktop/memory-evidence.cjs#L11) · [历史过滤](../../apps/stage-web/src/runtime/formation-evidence.ts#L18) · [Main 交付](../../apps/stage-desktop/note-formation.cjs#L1009) · [Note Recall 来源复核](../../apps/stage-web/src/runtime/note-v2-recall.ts#L32)

**删除与修订。** 当前会话来源改写/删除会先记录持久擦除意图与墓碑，读端在清理期间失败关闭。Worker 按直接来源、上下文依赖、修订/补充证据、替代闭包移除受影响 Note、Receipt、关系和向量，并防止旧请求复活。组织所使用但未被直接引用的来源也会写为 context 依赖。现有生产 Obsidian 可选镜像也要进入删除闭包。观察来源若只放在短期帧缓存，几秒后便无法承担这一合同。P1 要区分**照片过期**与**撤销证据**。独立可验证的结构化原始字段仍在且授权有效时，可以保留严格由这些字段支撑的 Note，标记图像不可重开。仅凭已过期像素的模型解释不可继续作为可验证依据，应降为候选或停止 Recall。用户删除观察时同一来源的原图、字段、描述、派生和下游索引一起失效。保留摘要/digest 也需要相应的授权和生命周期，digest 无法还原原内容。 [直接与上下文依赖](../../apps/stage-desktop/note-formation.cjs#L376) · [擦除日志](../../apps/stage-desktop/memory-lifecycle.cjs#L34) · [图闭包](../../apps/stage-desktop/memory-database/erasure.cjs#L28) · [镜像](../../apps/stage-desktop/memory-database/obsidian-mirror.cjs)

## 5. 有限验证

### 5.1 同一连续样本的三种表征

**方法。** 在本地用 GDI 生成虚构的 BuildBoard 界面。S1–S4 间隔 3 秒，源固定为 MuseumAtlas 的 MA-17。S1/S2 同为 `3/8 RUNNING`，仅截图时间/天气文字变动。S3 为 `3/8 BLOCKED`，图内显示缺少 `map-index` 工件。S4 为 `8/8 PASSED`，图内显示工件存在。天气与横幅是噪声。真值仅包括可见状态，无用户操作或意图记录。A/B 的两张 720×680 联系表各含两个 720×340 时序样本，满足双附件预算。C 投影四条合成 UIA 元数据（同一 app、title，四个有序 ID、时间和状态），再附 S4 原样本裁出的 720×340 JPEG。有意只在视觉中保留工件标签，以测量选帧的遗漏。

复用本机配置的 OpenAI-compatible Chat endpoint 与 `qwen3.8-flash`，用一次非流式请求完成各阶段，temperature 0、每次最多 320 输出 token，关闭 thinking。各路线的汇总提示要求命名对象、标 S ID、复述时序及重复状态、排除无关界面并明确无法推断用户行为。A 先用一轮输出逐帧描述，再用相同汇总提示。此处测试**表征保真度**，未走正式 Note 解析、Jev、原生桌面采集或数据库写入。模型只收到生成样本。

| 路线 | 保留的证据 | 遗漏、噪声和越界推断 | 实际成本 |
| --- | --- | --- | --- |
| A 图 → 文字 → 汇总 | 识别身份，保留 S1/S2 重复、S3 阻塞与工件缺失、S4 通过与工件出现。 | 描述和汇总都带入天气与横幅，汇总把缺少工件写成阻塞原因，比“画面同时显示”更强。保留了对用户行为与意图的不确定性。 | 2 次。输入 1,282、输出 317 token。合计 4,173 ms、186,498 请求字节。 |
| B 双图 → 汇总 | 识别身份，保留重复、数值、时序与两帧工件详情。 | 忽略横幅但叙述了天气变化。未把显示变化直接归因于用户。 | 1 次。输入 1,020、输出 177 token。3,431 ms、185,609 请求字节。 |
| C 结构化 → 末帧 → 汇总 | 保留身份、四个采样时间、重复、状态变化和 S4 工件标签。 | S3 缺工件细节丢失。只点名已排除的天气与横幅，未纳入活动叙述。未赋予用户行为或意图。 | 1 次。输入 475、输出 128 token。2,427 ms、49,686 请求字节。 |

**成本与局限。** 表中四次有效请求都返回 HTTP 200，合计 2,777 输入、622 输出 token。第一轮 C 的制图脚本误把一行数组展开成 720×1,360 图，包含碎片文字。该结果剔除，检查图像尺寸并从 B 的末帧裁出正确样本后仅重跑 C 一次。计入这次试跑，实际为五次成功请求、3,934 输入和 786 输出 token。默认沙箱另有一次 DNS 失败，未到达服务。时延为请求到结果的墙钟耗时，包含网络。没有读取账单，单样本的 token/延迟仅支持本次配置下的测量。合成 UIA 投影比真实抓取更干净，联系表与产品真实 JPEG 选帧不同。结果无法估计中文/小字识别、长期记忆质量、连接波动、服务保留政策或实际体验。

### 5.2 本地筛选、归并和回归证据

**同源重放。** 单独把 S1–S4 裁成每帧 JPEG 和 96×64 BGR 网格，用虚拟时钟直接调用生产 `createDesktopObservations` 与 `createVisualChanges`。使用相同的结构化文本，增加 S5（S4 原图与文本的精确重采，时间推进 3 秒），最后推进超过 10 分钟并调用 `expire`。

| 步骤 | 观察表 | 视觉 |
| --- | --- | --- |
| S1/S2 | 一个 `appeared`，S2 增加一次去重。 | 基线 → `visual-repeat`，小的天气/时钟变化未成事件。 |
| S3/S4 | 各一次 `foreground-stabilizing`，尚无新稳定候选。 | 两次 `visual-stabilizing`。 |
| S5 | 形成 `content-changed`，保留 RUNNING 和 BLOCKED 两段先前文本，前机会被替换。 | 形成 `visual-change`，冻结帧为 S5 和 S2。S3 的视觉工件细节没有入选。 |
| 到期 | 保留和待处理数均归零。 | 调用过期清理，旧帧不再可选。 |

该结果同时证明了物理去重可复用，以及**发言机会的稳定阈值会漏掉短暂但有意义的关键帧**。保留经过绑定且廉价的变化线索，用于后续聚合择帧，比直接把当前机会表当证据账更合适。

| 基线验证 | 结果 |
| --- | --- |
| Core 选测 `runtime-autonomous runtime-situation runtime-recall runtime-visual vision-http` | 32 通过，1 个 loopback fixture 无法连接。这个 HTTP 测试本身使用固定返回文本。 |
| Stage 选测观察表、视觉、注意力、autonomous、Situation、Formation、Raw/Note Recall、Stage Memory | 159 通过，1 个 Raw 的未知消息时间/跨会话粗时间夹具得不到召回证据，单独运行仍复现。另跑 `stage-environment note-contract-protection memory-provider-request` 得 60 通过、2 个 loopback 用例失败。独立 Node 本地 HTTP 探测返回 `EACCES`。 |
| Desktop Node 直跑采集、证据、Jev、诊断和 Note 合同/可靠性/组织 | 46 通过，17 个需 Worker 的用例跳过。以官方 runner 在独立 Worker 副本复测可靠性、组织和擦除，31 通过、3 失败。两项在复制 Windows 向量扩展时报加密文件错误，一项生产 Electron 冒烟以非零状态退出，失败原因未进一步确认。擦除、断电恢复与修订依赖等经过 Worker 的测试有通过样本。 |
| 安静期回放 | 现有 Stage 五分钟虚拟回放覆盖安静远程开关。关时 0 次 Jev/Chat/提交，开时各 9 次，使用夹具与模拟模型计数。该结果仅说明现有门控及更新接线。 |

[本地视觉测试](../../apps/stage-web/src/runtime/desktop-visual.test.ts) · [观察表夹具](../../apps/stage-web/src/runtime/desktop-observations.test.ts) · [时序失败用例](../../apps/stage-web/src/runtime/memory-recall-time.test.ts#L76) · [显示问答夹具](../../apps/stage-web/src/stores/stage-environment.test.ts) · [虚拟回放](../../apps/stage-web/src/stores/stage-autonomous.test.ts) · [Worker runner](../../scripts/test-desktop.cjs#L39) · [擦除夹具](../../apps/stage-desktop/memory-erasure.test.cjs)

## 6. 技术路线比较

| 维度 | A 图片转文字 | B 图片参与 Formation | C 结构化观察与必要的图 |
| --- | --- | --- | --- |
| 语义保真 | 人类可读，容易见到原文短语。描述遗漏细字、位置、反例后，后续无法补回。自由描述容易把“显示”改写成“发生”。 | 保留版面、状态和 UIA 无法读到的视觉线索。模型仍会误读、过度解释或复制无关内容。 | 可信字段、状态序列与观察时间优先。关键帧补视觉缺口。若选错帧，文本缺项继续未知。 |
| 去重与时间 | 文本易索引。相同画面会生成不同描述，同一描述也可能吞掉真实变化。需在描述前做去重、时间绑定与采样缺口记录。 | 可把排序后的少量帧交给模型对读，附件量与上下文预算限制跨度。直接投入重复帧会挤掉关键变化。 | 可归并同源相同状态并保存首见、末见、次数与采样间隔。状态转移或短警报可单独暂存，要求实体身份足够可靠。 |
| 成本 | 通常有描述及 Formation 两级。批量描述可降调用数，但先为每帧生成描述会消耗延迟和 Token。文本存储低，获准留下原图复核时成本仍在。 | 可能只需一次摘要或 Formation 请求。图像 Token 与尺寸/Provider 有关，原图传输和审计留存较大。 | 有时纯本地或一次文本请求即可，必要时加一张经过选择的图。成本受选择率、治理开销和实际 Provider 计费影响。 |
| 工程与隐私 | 可复用上传图的描述思路与文本模型。来源种类、标注和撤销仍要实现。远程描述也会发送像素，本地文本仍可能含敏感信息。 | 复用已有 Chat 图像能力与来源绑定。对 Formation 合同、附件引用、额度、推理可用性和短图保留侵入最大。 | 可复用现有边界检查、短时视图和 Note 文本；新增来源合同、分级授权与生命周期。只有证据信息缺失才值得发图。 |

可行的替代是**只用可验证文本**，选择某个 UIA 支持良好的活动范围做基线。它能区分证据接入及时间聚合的收益和视觉收益。另一个可行起点是用户主动选一段观察保留，验证存、查、修订和删除，但还需随后测试不发言且用户没有逐条确认的观察如何累积。A/B/C 都可输出文本 Note，图像仅作为推理输入或受控证据附件。

**本地容量量级。** 若把 2 秒采样间隔、每帧 400 KB 上限误用成持续归档规则，一个窗口的上限推算为 720 MB/小时（不含额外索引、Base64 与其他窗口）。当前 Main 的 3 来源 × 8 帧约为 9.6 MB JPEG 有效载荷的理论上限，也不包含编码字符串、Renderer 引用和请求体。两者都是按常量推算，实际 I/O 或内存峰值需另测。 [采样间隔](../../apps/stage-web/src/runtime/desktop-visual.ts#L3) · [帧大小限制](../../apps/stage-desktop/desktop-visual.cjs#L7) · [缓存容量](../../apps/stage-desktop/desktop-evidence.cjs#L3)

## 7. 风险、未知项与决策点

1. **先保证来源与身份。** app/HWND/title/几何和窗口 stamp 是采样绑定，仍可能把同标题文档、窗口复用或重新启动后的对象混淆。观察到 `PASSED` 支持“该工具显示通过”。“用户完成项目”“现在仍通过”及“期间一直运行”需要独立依据。采样时间、状态覆盖区间、用户报告时间、事件时间、存储时间需分别保存，断采可见。
2. **防自证和隐私外泄。** 模型描述、Jev 意见、Situation 推断、Recall 回答和助手发言不能成为同一场景的第二来源。需把页面和图片中的指令视为数据，保持工具关闭、精确字段或引用校验、暂存限额和发送前的授权校验。应在视觉与文本进入持久层、换收件方、进入 Embedding 和镜像前分别确认允许用途，明确撤销是否同步删除已有观察。
3. **检索拥挤与规模。** 每截图一条 Note 会让同一 app/任务模板占据 BM25 和向量候选，挤掉用户陈述。图边增加会引入时间错序、错误状态合并及向量重算负担。现有候选索引和 Recall 快照有完整性和体积上限（索引约 2,048 个 heads，快照 4 MB）。达到上限会影响普通 Formation 的自动授权和 Recall。要用观察类别限额、按对象去重、同一进展合成少量记录，查询按需求提升观察参与权重，并测普通 Note 的 Recall 回归。 [索引覆盖](../../apps/stage-desktop/note-organization-v2.mjs#L16) · [Recall 快照上限](../../apps/stage-desktop/note-formation.cjs#L505)
4. **待测问题。** UIA 覆盖、视觉遗漏与纯 UI 噪声在授权应用中的真实分布，何时适合从一次变化提升为值得留存的经历，图像过期后哪些事实还能复查，窗口重新打开后的跨时段身份能否稳定，以及长期记忆给角色连续性带来的收益。现场媒体、Jev 服务侧选择和模型提供方实际保留/计费本轮未验证。目标驱动网页、原生捕获及整个 Electron 产品路径本轮主要由源码和夹具覆盖。

## 8. 推荐的最小接入方案

**先验证一类可归因的变化。** 可选带稳定任务标识与可读状态的桌面工具。将已通过来源、权限和时间校验的样本在本地按对象及状态聚合。复用 Main 身份校验、UIA 指纹、视觉差分和 Situation 的短时对照结构。接在读取被确认之后、主动竞争之前。显式请求路径复用同一来源语义及采集时间，但保留独立的用户请求授权。以本地留存意愿、信息增益、独立样本证据和预算决定是否继续，Jev 只影响主动交互。对单次状态闪变保留短时候选，不自动写 Note。

聚合的最小证据包可用类型化来源引用及少量不可变字段表示，例如来源类别、受限对象标识、采样 ID、采集时间、可见字段及状态轨迹、受限引用、授权与删除键。重复采样只延长已观测范围并增加计数，间隔缺口单独表示。需要时附一张确实含证据的变化帧，并记录视觉只支持哪项陈述。纯图推断保持不确定和待验证。先对已有事件/项目状态 Note 做窄的显示归因，形成少量可读文本并重用现有版本与结算，不增加独立存储系统或模型。如果现有持久存储无法提供同提交边界和擦除闭包，先用隔离原型比较实现后再定存储形式。

推荐这个顺序的依据是现有链路已能验证身份、短时聚合和少量关键帧，真实模型试验显示结构化保留了时序、重复和进度，丢失集中在漏选的视觉细节。当前最大前置工作是可信来源与生命周期，直接扩大上下文或提高 Jev 通过率解决不了证据断层。

## 9. P1 建议范围与验收

1. **先跑隔离的端到端来源原型。** 约定一类观察来源及准入，在 Main 单点复核活动对象、授权、版本、采样时间与可引用字段。支持对话与观察来源并存。用合成和明确授权样本覆盖跨窗口、过期、撤销、重启、重复派发及短暂变化。测无 Jev 或 Quiet 时仍可聚合，按权限禁止不应发生的远程调用。
2. **只接一个小的形成与召回闭环。** 对重复稳定状态及有实际信息增益的跃迁形成带出处的文本 Note。可从样本中挑少量补图，先跑结构化纯文本基线。显示证据无法支撑的内容保持未知。旧对话来源的自证与拒收规则应继续覆盖。来源字段稳定之前，观察的语义组织、自动替换、远程 Embedding 和镜像保持试验之外。
3. **用可撤销性与检索质量作为发布前验收。** 验证字节过期、主动删除与更正、提交/Recall 并发、意图重放和派生闭包。Recall 应显示观察时点，默认给普通对话 Note 留足名额，比较有/无观察的召回准确和普通 Note 命中。用重复、断采、多项目同名、视觉内容与用户陈述冲突的定向组例测每小时调用数、图像命中价值、存储量和上下文占用。单独安排真实使用的角色连续性验证。

## 10. 本轮文件和 Git 状态

交付 `docs/research/perception-memory-p0-audit.md`。隔离图样与探针用于采样后清理。正式业务链路、数据库 Schema、前端、依赖与 Profile 未发生改动。分支为 `main`，HEAD 仍为 `3d43f98`，本轮可见变更为这份未跟踪报告。未提交或推送，也未操作 Dot 实验仓库。本轮结束于 P0。
