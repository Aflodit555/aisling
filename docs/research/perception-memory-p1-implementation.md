# Project Aisling P1 观察记忆实现

2026-12-10 · 主线基线为 v0.4.0 工作区 `3d43f98cea8076184f13850b7183042a2c69a11c`。本轮实现了结构化前台观察的正式 Formation、Note 持久化、历史召回与证据撤销。生产入口、受信测试注入、真实模型验证和待测的 Windows 实际体验见下文。 [P0 审计](perception-memory-p0-audit.md)

## 1. 实际架构

```mermaid
flowchart TD
  W["Windows Kernel 前台 UIA"]
  M["Electron Main · 校验采样和窗口身份"]
  C["观察归并 · 受限窗口与字段"]
  V[("既有 Profile · 独立观察来源")]
  A["Stage / Situation / 主动注意力"]
  F["既有 Note Formation · Main/Renderer"]
  L["现有 Chat Provider · 判断是否值得保留"]
  D[("LadybugDB · 文本 Note、证据、Receipt、关系")]
  R["普通用户回合 · 现有 Note Recall 与来源授权"]
  E["既有擦除日志、墓碑和事务"]
  U["普通对话 · 独立的会话来源"]
  W --> M
  M --> C
  M --> A
  C --> V --> F
  U --> F
  F <-->|"结构化字段 / 保留决定"| L
  F -->|"Main 投影文本并校验"| D
  V -->|"身份、版本、期限复核"| R
  D --> R --> L
  V -->|"过期或撤销"| E --> D
```

生产入口位于 Electron Main 的 `aisling:desktop-awareness:read`。完成 Kernel 序号与时钟校验、窗口身份回读及 IPC 文档/授权复核后，Main 将绑定样本送入观察归并，再把样本返回 Renderer。这个入口早于主动注意力竞争。Jev 未配置、返回 NONE、角色处于 Quiet 或发言冷却时，已有授权的采样仍可独立积累。P1 采集持续轮询中的前台 UIA，沿用其来源绑定与授权。Situation 和主动视觉仍为即时理解服务。 [Main 接点](../../apps/stage-desktop/desktop-app.cjs#L949) · [源绑定](../../apps/stage-desktop/desktop-evidence.cjs#L72) · [归并器](../../apps/stage-desktop/desktop-observation-memory.cjs)

## 2. 来源授权、筛选与聚合

- **显式范围。** Memory 设置允许授权一个应用名称、一个精确窗口标题、一个显示字段。匹配形状为独立 UIA 可见行 `字段: 值` 或 `字段：值`，同一采样中必须唯一。授权绑定当前 Chat 收件方和独立授权 ID，默认关闭。启用采集需要 Desktop Awareness、Memory 与 Formation，历史 Recall 另外要求 Note Recall 和当前 Desktop 授权。收件方变化或在设置中选择关闭并删除会撤销该授权下的全部观察及依赖。暂时关闭 Desktop Awareness 会暂停观察与注入，配置中的同一授权仍可在重新开启后使用。 [配置与授权](../../apps/stage-desktop/observation-contract.mjs) · [设置入口](../../apps/stage-web/src/pages/settings/memory.vue) · [Main 授权](../../apps/stage-desktop/desktop-app.cjs#L750)
- **身份与时间。** 归并比较 Main 确认过的窗口代际标记、授权、应用、标题和字段。存储中只有范围哈希，未写入 HWND 或原始窗口代际标记。相同值续记首末采样时间、首末序号和计数。前台换窗、授权不匹配、缺字段、序号缺口或超过 4.5 秒的采样间隔会拆开轨迹。即使应用名和标题相同，不同窗口代际也独立。若受权标题出现多个已写入 Note 的窗口代际，Recall 暂停选择该标题的观察 Note，避免把它们误认成同一对象。 [归并与断采](../../apps/stage-desktop/desktop-observation-memory.cjs) · [Main 召回快照](../../apps/stage-desktop/note-formation.cjs#L598)
- **保留变化。** 本地暂存至多 5 个不同状态、30 秒。末状态有两次采样且至少相隔 0.9 秒时才送入持久候选，这期间保留仅出现一次的中间状态。未稳定的单步候选不能直接成为 Note。重复状态或其他字段的变化不会新增观察。落盘的同范围相同轨迹会去重，持久候选之间至少隔 10 秒，待处理候选最多 4 个。每次授权的观察源合计至多 128 条，满额停止准入，等待自然到期或用户删除。未形成的候选通常只保留 5 分钟处理窗口。 [字段合同](../../apps/stage-desktop/observation-contract.mjs) · [Main 候选边界](../../apps/stage-desktop/note-formation.cjs#L268)

这比 P0 的一般性建议收窄到一个明确的结构化字段。桌面 UIA 目前缺少可普遍验证的 DOM/应用对象标识。指定范围让首轮能用编程可校验的字段证明来源，同时避免把整段窗口正文纳入新的持久用途。窗口标题本身无法识别同一个 HWND 内切换且标题不变的不同对象，因此应选择标题确实包含可区分对象的窗口。视觉差分与图片缓存不会进入这一合同。P0 已证实固定末帧会漏中间细节，P1 先将短暂的**结构化**变化保留下来，按需关键帧及其可撤销引用留待后续。

## 3. Formation、Organization 与 Recall

| 环节 | 正式实现 |
| --- | --- |
| 来源合同 | 观察存入既有 Desktop KV Profile 的 Main 专用键 `aisling.observations.v1`。一个不可变观察体包括来源类别、窗口范围哈希、授权摘要、字段和采样轨迹。逻辑 `ObservationEvidenceRef` 以保留前缀区分，Worker 仍使用现有三元组 `sessionId/messageIndex/digest` 作为不透明的存储键。普通会话不得占用该命名空间。Main 重验结构、digest、范围授权与时效。无需图数据库 Schema 迁移。 |
| Formation | 观察使用已有持久批次、Renderer 背景泵和 Chat Provider。每次一个来源，最多每分钟派发一次，只在普通会话 Formation 无待处理任务且前台空闲时启动。Provider 输出是否保留这一布尔决定。Main 构造固定的 `desktop-display` 文本 Note，保留逐次显示状态和不确定性，无法借输出新增主体、用户行为或事实。空决定不写 Note。模型输出及事务分别有现有任务与 Receipt 的故障边界。 |
| Organization | 观察 Note 通过现有 Worker 的 ADD、版本和关系事务。两个源有同一授权及窗口代际、共享可核查的边界采样且末值确实不同，才可写 `STATE_CHANGE` 边。不同窗口或断采没有自动连边。观察与普通自述各自授权，观察不参加普通语义组织、自动覆盖和补充用户证据。 |
| Recall | Main 回读已授权且未过期的原始观察，发布经核查的 Note 及观察时间。Renderer 需要查询命中观察标题，先填普通 Note，再用剩余预算放最多一条观察 Note。Core 通过 `usesDesktop` 和独立 Memory lease 处理历史观察，发送时标注观察来源及时间，不调用工具、不流式展示半成品。模型回来后再查快照，撤销或源变更会拒绝迟到答案。 |

[类型化证据](../../apps/stage-desktop/observation-contract.d.mts) · [权威回读](../../apps/stage-desktop/memory-evidence.cjs) · [形成合同](../../apps/stage-desktop/note-formation-contract.mjs) · [存储事务校验](../../apps/stage-desktop/memory-database/store.cjs) · [后台派发](../../apps/stage-web/src/runtime/note-formation.ts) · [召回打包](../../apps/stage-web/src/runtime/note-v2-recall.ts) · [Core 授权与派生标记](../../packages/core/src/runtime.ts)

### 普通对话与派生边界

Main 与 Renderer 共用会话证据准入，回查标记了环境请求、观察/视觉派生、Note 派生、自主短上下文或工具派生的消息时拒收。普通工具结果的最终聊天回答及模型使用此类历史得出的回复现在保留 `toolDerived`，它们不会成为新的 Formation 或 Raw Recall 来源。普通用户陈述的原文、角色发言的原有归因约束仍然适用。已有历史数据中源能够物理回读、却不满足新准入的 Note 留在数据库，不能通过该证据进入新形成或 Recall。观察回合的输出保留 `observationMemoryDerived`，再次拼装历史与长记忆时会筛除。历史观察和用户陈述可以同轮呈现，由模型保留两种出处。P1 不生成混合来源的长期结论。 [共用准入](../../apps/stage-desktop/memory-text.mjs) · [对话标记](../../apps/stage-web/src/conversation/conversation-store.ts) · [物理源检查与可信准入](../../apps/stage-desktop/memory-lifecycle.cjs#L110)

## 4. 隐私与生命周期

- **持久授权。** 只有指定字段、绑定标题、应用、采样信息和有限标识参与持久化。图像、整个窗口 UIA 树、密码与其他命中既有敏感文本过滤的内容不进入此链路。字段过滤是减少采集的防线，不能保证识别所有私密语义。请只授权自己愿意交给已配置 Chat 服务的字段。
- **记录失效。** 已提交、有待结算或结果未知的观察来源以末次采样起 30 天为上限，到期后即不能参加 Recall。物理清理由运行中的既有后台维护/读写准备完成，应用关闭期间由下次启动或运行访问处理。若未提出过写操作，过了处理窗口可直接清理候选。源为不可变记录，修订、冲突或后来的状态以独立观察表达。替换文件内容导致 digest 不匹配时，恢复检查会处理相应失效引用。
- **主动撤销。** 撤销把观察 ID 交给现有擦除日志，Main 读视图立即拒绝该来源。Worker 删除直接与上下文依赖的 Note、版本、关系/索引及相关 Receipt，写墓碑防重放。同一个闭环用例另用受控 Provider 验证请求发出后才撤销的情形。已交付显示在会话里的回答仍属于该会话，用户可通过会话删除清理。它携带派生标记，不作为新的独立认识使用。
- **额外出口。** 观察 Note 和观察依赖没有进入远程文档 Embedding、普通语义组织或 Obsidian 镜像。接收历史观察的 Chat 请求关闭工具。既有用户输入的远程查询 Embedding 仍按原设置工作，观察文本不拼入该查询。P1 下载/释放图片的问题与观察证据解耦，现有即时图片继续走原缓存期限。

[擦除闭包](../../apps/stage-desktop/memory-lifecycle.cjs) · [Worker 擦除事务](../../apps/stage-desktop/memory-database/erasure.cjs) · [镜像排除](../../apps/stage-desktop/memory-database/obsidian-mirror.cjs#L33) · [Embedding 排除](../../apps/stage-desktop/memory-database/store.cjs#L188)

## 5. 验证与成本

### 5.1 可复现的工程闭环

在独立测试 Profile 中，从受信 Kernel 形状注入生成样本，经生产 Main 的归一与 `desktopEvidence.register` 绑定进入 Formation。运行真实 LadybugDB Worker、Renderer Formation 泵、Recall 打包与 Aisling Core。测试桥省去了 Electron 进程内的 IPC 运输和真实 Windows 采集，既有生产入口接在同一绑定返回点。测试不会打开用户的实际桌面，也不会读取现有会话。

| 验证 | 结果 |
| --- | --- |
| 无 Jev 和无角色发言 | 没有 Jev/自主发言调用。观察获得后台 Formation 任务，前台忙碌参数使观察任务让路。 |
| 重复与短变 | 多次 PASSED 重采只得到一段轨迹，RUNNING、短暂 BLOCKED 和 PASSED 均存在来源与 Note。相同应用下切换窗口及采样中断没有形成跨对象/跨间隔轨迹。 |
| Note 持久化及关系 | 隔离 Worker 已写入普通用户陈述 Note 和观察 Note。确定性模型夹具另覆盖同窗口共享边界的两条观察之间写入真实 `STATE_CHANGE`，按时过期第一条来源后移除其 Note 和边，保留独立后继。 |
| 召回与撤销 | 关闭并重开 Main 服务及 Worker 后，新会话请求携带历史观察和独立用户陈述。撤销使旧快照失效，对两种 Provider 场景检查迟到回答被丢弃。持久观察和任务被清理，普通用户 Note 仍可召回，旧提交无法重放。 |
| 主线回归 | Core 选测 36 项通过，Stage 选测 83 项通过。隔离 Worker 的 Note v2、事务、擦除、镜像组合 20 项通过。最终 Desktop 无 Worker 选测 11 项通过，1 项 Worker 测试在该次运行中跳过，已在前述组合通过。类型检查和 Renderer 生产构建通过，构建有常规大包体提示。 |

[受信注入、真实 Worker 与真实模型的测试入口](../../apps/stage-web/src/runtime/observation-memory.integration.test.ts) · [现有擦除用例](../../apps/stage-desktop/memory-erasure.test.cjs) · [镜像用例](../../apps/stage-desktop/obsidian-mirror.test.cjs)

### 5.2 真实模型结果

两轮均复用配置中的 `qwen3.8-flash`，只发送合成 Profile 形成请求及合成召回对话。普通用户陈述的 Formation 使用预设响应写入真实 Worker，以便隔离观察问题。每轮实际外部请求为一次观察 Formation、一次历史 Recall，图片数为零。模型返回记忆决定后，由 Main 正式写入一个观察 Note。询问故意质疑中间是否曾 BLOCKED 并问能否确认用户做完了工作。

| 轮次与阶段 | 请求体 | 输入 / 输出 Token | 从请求到结果 |
| --- | ---: | ---: | ---: |
| 首轮 Formation | 1,251 B | 353 / 5 | 860 ms |
| 首轮 Recall | 2,551 B | 558 / 41 | 1,113 ms |
| 复测 Formation | 1,251 B | 353 / 5 | 1,384 ms |
| 复测 Recall | 2,728 B | 589 / 59 | 1,397 ms |

首轮 Recall 已收到完整轨迹，但回答只提 RUNNING 和 PASSED，漏掉用户质疑的 BLOCKED。它也把结构化 UIA 说成像素。随后在 Core 的历史观察策略中补充了对具体争议状态的核对要求，在载荷中明确声明来源是采样窗口字段。复测明确回答先看见 RUNNING 随后看见 BLOCKED，仍拒绝推断用户完成了工作。复测未复述末态 PASSED，也未明确引用更早的用户陈述，另有一个玩笑式猜测。两次少量样本能够验证接入和当前模型的表现差异，不能证明模型总能完整复述轨迹或在所有冲突场景下稳定归因。

共 4 次 HTTP 200，请求体累计 7,781 B，Provider 报告累计 1,853 输入及 110 输出 Token，未读取账单。每轮合并为 1 个观察源与 1 个观察 Note，另有 1 个普通 Note。观察 JSON 653 B，任务文件 2,347 B，含该隔离库 Schema 和两条 Note 的 LadybugDB 文件为 360,448 B。批次开始到含 Note 的快照分别为 1,199 和 1,691 ms。生产等待空闲及背景轮询时间另计，泵空闲时约每 15 秒检查。合成前台探针分别为 3.80/44.11 ms 与 2.79/46.50 ms（无后台/后台进行中）。探针无网络，显示前台能够在背景完成前返回，也观察到了同一进程调度下的差异。样本不足以估计生产延迟分布或完全排除前台竞争。

### 5.3 基线与尚未验证

在改代码前，同一 HEAD 单独重跑了 P0 的 Raw Recall 粗时间失败用例，本次通过。改动后目标套件中该文件 12 项通过，原失败保留为 P0 曾出现的结果。改动前本地 Node loopback 探测仍因沙箱返回 `EACCES`。P0 另有 Worker 夹具复制向量扩展时的 Windows 加密错误及 Electron 冒烟失败，原始报告记录在同一 HEAD。这两类用例本轮未整套复跑。P1 另选真实 Worker 的 Note v2、镜像和擦除用例执行，使用官方 runner 复制资源期间曾与新集成测试的 Worker 启动撞锁，改为顺序执行后集成测试通过。未用真实私人桌面、真实应用 HWND 或完整生产 Electron 会话进行体验验收。Visual-only 关键帧、连续数周的跨对象识别、生产延迟与角色连续性都仍待产品验证。 [P0 基线失败](perception-memory-p0-audit.md#52-本地筛选归并和回归证据)

## 6. 可见改动与实际体验测试方法

- **Main 与证据。** 新增观察归并器和可同时供 Main/Renderer 使用的观察合同。修改现有 Native→Main 接点、Profile 私有键、会话准入、Formation 任务路由、Note 存储授权、Recall 及生命周期。使用同一 Note 图和同一擦除机制。
- **Renderer/Core。** Memory 页增加一个字段级授权及“关闭并删除观察记录”。复用后台 Formation 泵和历史观察 Recall 标识，接通独立权限 lease、回复二次复验和工具派生标记。仅应用原有文本 Chat 模型。
- **数据库与部署兼容。** Graph Schema 不变。既有 Profile 无观察键时照常加载。当前工作区已用 `scripts/prepare-memory-database.ps1` 刷新本地 Worker 资源，以加载镜像过滤规则。若需在同一个 Profile 上回退到 P0，先在 P1 内关闭并清理观察、确认擦除完成，再回退。旧版本不了解观察来源和镜像排除合同。
- **体验测试。** 在隔离或授权的 Desktop Profile 中开启 Desktop Awareness、Memory、Formation 和 Recall。打开一个无隐私数据、标题固定且 UIA 将字段暴露为可见文本的窗口，例如标题 `MuseumAtlas MA-17`、字段 `Phase: RUNNING` 的本地测试窗口。填写实际进程名、准确标题和 `Phase`。保持测试窗口在前台，按约 1–2 秒节拍展示 RUNNING、BLOCKED、PASSED，最后保持 PASSED 至少两个采样。可把角色设为 Quiet 并保留背景 Formation 所需授权。等一轮后台检查后，新建会话，用标题问历史变化和中途是否曾阻塞。再用“关闭并删除观察记录”撤销，重新问同一个历史问题并检查普通对话 Note 仍可召回。相同场景中还可关掉 Jev 或先重启应用，验证采集准入和已存史料读取。
- **边界。** 本期仅支持一个已授权的前台窗口范围和字段。窗口自身不提供稳定对象身份时，标题匹配能力有限。只支持文本证据，不能从像素读出缺失的字段。没有单条观察的产品级编辑或删除界面，已有范围的整体撤销可用。用户明确陈述和显示证据可在 Recall 相互对照，混合证据的长期 Formation 待验证。

## 7. Git 与交付

工作区为 `D:/Project/demo/project_Aisling`，分支 `main`。开始时仅有未跟踪的 P0 报告，本轮完整保留。P1 修改 Desktop、Stage 与 Core 的既有文件，增加观察合同及类型、归并器、集成测试和本报告。变更均未暂存。Git 忽略目录下还包含构建产物、官方 Worker 刷新备份及基线夹具目录。HEAD 保持 `3d43f98cea8076184f13850b7183042a2c69a11c`，没有提交、推送或发布版本。未操作 Dot 实验仓库。完成范围为 P1。
