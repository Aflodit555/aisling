# Project Aisling · P3 真实运行故障审计

## 结论

第二轮的观察记忆在 **Main 授权入口**停止。12 月 12 日 18:04 启动的实例确实使用隔离 Profile，普通 Formation 在 21:50 成功写入一条普通 Note。到 12 月 13 日 00:07 的核查点，Profile 中没有 `memory.observation` 字段及授权 ID。把这份落盘配置代入现有 Main 策略会通过桌面感知与 Chat 收件方检查，但拿不到观察记忆授权。观察归并器遇到缺失授权便清空当前轨迹并返回，早于正文筛选、时间聚合和模型派发。候选键、派发时间戳、观察任务和观察 Note 均无落盘痕迹。 [Main 权限回读](../../apps/stage-desktop/desktop-app.cjs#L529) · [服务入口](../../apps/stage-desktop/note-formation.cjs#L294) · [归并入口](../../apps/stage-desktop/desktop-observation-memory.cjs#L19)

这是可确认的直接阻断条件。现有记录无法区分本轮未点击 **Allow observation memory**、点击后保存失败、之后撤销授权，或另一笔配置保存覆盖授权。也无法测量获得有效授权之后的真实采集和过滤表现。第二轮的普通 Note 及主动发言都可以在这项授权缺失时发生。

## 运行环境与权限

时间均为北京时间。审计数据截点为 2026-12-13 **00:07:51**，第二轮统计从 2026-12-12 **18:04:22** 的 Electron 启动算起。检查了进程树、指定隔离 Profile 的落盘设置和结构化记录。对数据库与 WAL 连续读取两次并校验字节一致，随后通过临时副本的只读连接查询 Note、修订和 Receipt，查询后移除临时文件。当前授权判定是将落盘配置代入实际源码中的纯策略函数，并结合运行记录交叉核对。当前实例没有该阶段的内存诊断事件。

| 项目 | 核查结果 |
| --- | --- |
| 工作区与代码 | `D:/Project/demo/project_Aisling`，`feature/perception-memory`，HEAD `8b830d240b2449ac0cbb6a96a1a0ce95527bf3a8`。读取的 `main` 引用为 `3d43f98cea8076184f13850b7183042a2c69a11c`。审计前工作树干净。 |
| 启动方式与构建 | `pnpm start:desktop` 的父子进程链可见，实际启动器为 `dev-desktop.mjs --prod`，Electron 44.4.3，Main PID 35676，Renderer PID 35468。构建目录的 Renderer HTML 与 `memory-DbsD1BHb.js` 同为 18:04:22 写入，早于该 Renderer 启动，包含 P3 的授权成功文案。窗口版本号沿用 0.4.0。启动方式、时间和产物均与 P3 构建一致。运行中进程无可读的嵌入 commit ID，无法独立证明所有已加载字节均来自该 commit。 |
| 实际 Profile | Electron 子进程与 Worker 23624 都指向 `%LOCALAPPDATA%/Aisling-P3-test-20261211-083221`。早前截图所示的默认 Profile 是另一次启动。此次核查使用的路径经过运行中 Worker 确认。隔离副本的 Obsidian 镜像为关。 |
| Worker | 实际运行工作区内 `.local/memory-database/runtime/node.exe`，版本 24.12.0。准备目录通过当前源码资源一致性检查，本地 LadybugDB 为 0.22.1，存储版本 49。Main 对 Worker 的 ready 握手还会校验 Node、架构、LadybugDB 版本及 Schema。普通 Note 的提交提供了本轮实际读写成功的对照。 |
| Chat 与常规开关 | 落盘 Chat 路由为 OpenAI-compatible，阿里云 MaaS，`qwen3.8-flash`。Desktop Awareness、Memory、Formation、Recall 均开。按 Main 策略回读，桌面感知许可和当前 Chat 收件方有效。 |
| 观察记忆授权与路由 | `memory.observation` 字段不存在，授权 ID、版本及收件方绑定均缺失。Main 的 `observationGrant` 返回空。当前没有一个可与 Chat 路由比对的观察授权，无法判断曾经出现过绑定失效。00:03:56 是配置与会话共用文件的最后修改时间，不能用它给授权动作定时。 |
| 日志覆盖 | 第二轮 Renderer 命令行没有诊断标志，现有 JSONL 最后修改于 2026-10-28。旧日志的样本、Jev 统计与本轮无关。 |

[构建版入口](../../scripts/dev-desktop.mjs#L164) · [Profile 选择](../../apps/stage-desktop/desktop-profile.cjs#L34) · [Worker 校验](../../apps/stage-desktop/memory-database/client.cjs#L11) · [Main 权限](../../apps/stage-desktop/desktop-app.cjs#L742) · [诊断限界](../desktop-diagnostics.md#开关与位置)

## 实际链路与计数

| 阶段 | 第二轮已核实产出 | 拒绝及原因 |
| --- | --- | --- |
| Windows Native 真实采样 | **总量未知**。会话留有 21 次已交付的主动发言，其中 20 次是前台窗口、1 次是媒体。20 次前台发言各有一个不同的采样时点，12 次带有非空且未被整体标为 `[redacted]` 的短摘录。 | 采集失败、原始 UIA 空值及未被选中窗口的统计未知。已交付发言来自单独的派发路径。 |
| Main 来源绑定与观察授权 | **实际绑定总量未知，授权可接受状态为 0**。本轮没有持久观察授权，Main 取不到 grant。 | 每次传入收集器的数量与身份拒绝数量未知。缺少活动范围内的逐样本事件。 |
| 正文提取与有效观察 | **未知**。没有记录显示有样本通过观察授权进入文本提取。拿 12 条已脱敏的会话摘录进行纯函数检查均可通过，这只能确认主动发言路径曾有可读文字，无法复原观察入口看到的整块 UIA。 | 完整 UIA 被整块拒绝、裁剪后语义丢失及实际拒绝率未知。 |
| 去噪、跨采样聚合与候选 | **内存候选数未知，已证实持久化 0 条**。Profile 中 `aisling.observations.v1` 键不存在，正常候选过期和撤销清理会保留该键并写回过滤后的数组。 | 聚合门槛、重复、断采及候选容量分别丢弃多少均未知。 |
| 持久任务登记及后台派发 | **0 条观察任务，0 次可核实派发**。账本无观察批次和 `lastObservationAttempt`。该时间戳与观察任务在同一次账本更新写入。 | 无观察任务进入可区分排队、前台取消、失败或过期的阶段。 |
| Chat Provider 请求 | **0 次观察 Formation 调用**。当前实现必须先登记派发再由 Renderer 请求。 | 逐次网络日志缺失，普通聊天及 Jev 调用总量未知。 |
| 模型认识及引用校验 | **0 条观察认识进入校验**。没有观察模型返回。 | 模型返回空认识、解析、限流、超时和引用拒绝均无本轮观察案例可评估。 |
| Note 事务写入 | **观察 Note 0，mixed Note 0**。库共 30 条普通 Note，本轮 1 条新增、0 条修订。另有 1 张既有 Note 关系操作 Receipt。 | 没有观察 Receipt。普通写入提供同一个 Worker 的正对照。 |
| Note Recall | **可用观察 Note 0**。 | 普通 Recall 实际命中次数未知，无法在本轮验证历史观察召回质量。 |

普通 Formation 在 18:04:24 开始的一个任务收到 `proposal-undecided`，账本把它放在 `parse` 失败类。21:50:40 开始的另一个任务正常结算，21:50:42.828 数据库写入 `open-question/direct`，账本项目为 `applied/committed`。还有 1 个普通批次处于 `collecting`。这些均没有观察来源。归零点不在 Worker 对观察提案的处理。 [普通及观察派发顺序](../../apps/stage-desktop/note-formation.cjs#L1252) · [任务结算](../../apps/stage-desktop/note-formation.cjs#L585) · [主动发言来源元数据](../../packages/core/src/context.ts#L57)

## 源码核查与次要假设

1. **前端授权与 Main 落盘。** 设置页在桌面感知和普通 Formation 已启用、Chat 已获授权时，仍显示独立的观察许可按钮。点击会生成或保留授权 ID，设置版本 2 并绑定当前 Chat 路由。Renderer 等存储写入成功后才更新内存状态。Electron 存储桥同步返回是否写成功，失败时设置页显示错误。加载时，路由不匹配的观察授权会被过滤。Main 每次从 Profile 读取，入口还核查 Memory、Formation、Desktop Awareness 和当前 Chat 收件方。当前设置页面的成功状态仅由 Renderer 本地配置决定，没有持久的授权动作或 Main 接受结果审计。现有实现允许指出当前缺项，无法回放它为何缺失。 [设置页](../../apps/stage-web/src/pages/settings/memory.vue#L113) · [授权写入](../../apps/stage-web/src/stores/settings.ts#L187) · [读取与保存](../../apps/stage-web/src/config/local-storage-config-store.ts#L68) · [Main 存储桥](../../apps/stage-desktop/desktop-store.cjs#L107)
2. **原生采集和过滤风险。** 普通连续读取经 Native 请求、序号及时间校验、窗口身份回读和 IPC 权限复验。Main 在返回 Stage 前尝试加入观察链；显式问当前窗口调用另一分支。有的身份拒绝会把无 `sourceStamp` 的上下文返回给 Stage，观察收集器则直接拒绝。有效采样仍可能因窗口标题和 UIA 空值、敏感模式、超过 60 秒无输入、不连续序号或超过 4.5 秒间隙断段。文本先检查整块局部 UIA，再保留头尾最多五行、每行 76 字符。标题加入范围哈希，窗口同一而标题变化也会断段。静止状态须形成约八秒采样跨度，两个状态可在切窗或断采时封段，四个状态可提前触发。发出候选后有 10 秒近距拒绝、最多 4 个待处理和 128 个保留源限制。上述是授权后的实际过滤点。本轮无对应事件可计算真实损失率。 [Electron 入口](../../apps/stage-desktop/desktop-app.cjs#L952) · [Native 绑定](../../apps/stage-desktop/desktop-evidence.cjs#L72) · [摘录](../../apps/stage-desktop/observation-contract.mjs#L52) · [聚合与容量](../../apps/stage-desktop/note-formation.cjs#L294)
3. **调度与取消风险。** Renderer 因用户正在发送或处理上传而暂停观察派发，开始忙碌时会同步取消正在运行的观察请求。这里的用户忙碌判定为 `sending || visionProcessing`，自主发言自身未被列入这一判断。普通待办和未结算任务优先，空闲轮询约每 15 秒进行，观察派发间隔最少 60 秒，候选超过 5 分钟不再派发。已失败及取消的观察任务没有自动重试，原候选只要仍有该批次也不会被再取用。该策略确实可能在授权后造成遗漏。本轮没有观察任务，所以没有证据把本次归零归因于抢占、取消或候选过期。 [忙碌与取消](../../apps/stage-web/src/stores/stage.ts#L115) · [后台泵](../../apps/stage-web/src/runtime/note-formation.ts#L119) · [失败状态与重试](../../apps/stage-desktop/note-formation.cjs#L1420)
4. **Formation 合同和写入。** 后台观察请求用当前 Chat Provider，只发采样文本和经验证的上下文。Renderer 解析结果，Main 用不可变观察源及原始用户消息复验，Worker 完成交易。有效空结果可以结束批次而不写 Note，与请求错误、引用不合法和写入失败是不同结果。本轮没有到达模型，也没有可核对的真实观察 Prompt 或认识。 [模型请求](../../apps/stage-web/src/runtime/note-formation.ts#L78) · [Main 提案与来源复验](../../apps/stage-desktop/note-formation.cjs#L1372) · [Note 存储](../../apps/stage-desktop/memory-database/store.cjs)

## P0–P3 验证覆盖的边界

P0 审计描述过原生采样、注意力和证据治理的边界，早期视觉模型实验验证的是合成画面表征。P1 用受信样本和明确字段验证候选、真实 Worker 及撤销。P2 扩大为一般 UIA，真实模型在合成来源下形成和召回。P3 加入行级来源、取消及真实模型复测，Electron 冒烟跑了构建版 Stage，但输入与模型为夹具。观察集成测试直接提供 `consent: () => true`、`observationActive: () => true` 和已有 UUID 的 `observationGrant`，以合成 HWND、窗口代际、几何及人工推进时钟调用 Main 模块。它覆盖通过授权之后的链路，跳过用户点击、Electron 同步存储、运行时路由绑定及真实采样噪声。该测试通过与本轮真实 Profile 缺少授权可以同时成立。 [P0 审计](perception-memory-p0-audit.md) · [P1 实现](perception-memory-p1-implementation.md) · [P2 实现](perception-memory-p2-implementation.md) · [P3 验证](perception-memory-p3-validation.md) · [集成夹具](../../apps/stage-web/src/runtime/observation-memory.integration.test.ts#L95)

## 最小修复建议与下一次验收

先改进可见状态及诊断。桌面感知、形成和召回打开时，在 Memory 中清楚显示独立的观察授权状态。授权保存后，由 Main 回报已生效、缺失、路由不匹配或存储失败。仅返回状态与原因，不暴露 ID、endpoint 或窗口正文。增加与现有诊断开关联动的少量阶段计数，覆盖授权拒绝、来源绑定、文本过滤、候选落盘、派发取消、空结果和写入。保留现有授权边界、阈值和模型合同。另补一个经过构建版 Electron 配置桥的授权持久化回归，包含保存后重新进入设置以及重启复验。

当前留存证据足以定位这两轮的直接准入条件，本轮不需要启动新的真实模型或改变用户现场。后续如需验收有效授权后的原生链路，可由用户在同一隔离 Profile 的 Memory 页点击 **Allow observation memory**，确认出现 **Observation memory is enabled.**，然后只使用一个同标题的空白测试窗口展示约三秒的异常文字及数秒后的结果。保留约 75 秒空闲。若仍无观察候选，可在一次单独的短诊断启动中启用已有 `AISLING_DESKTOP_DIAGNOSTICS=1`，保持回复正文诊断关闭。核对 Main 的 `sample-success`、`source-register/source-rejected` 与实际落盘键和任务账本。现有开关尚无法记录收集器内部每一条过滤原因。

## 交付现场

审计文件位于原研发分支。审计只新增本报告，业务源码、构建产物、Worker 资源、启动进程、Profile 和 Git 引用未被本次审计改动。数据库查询使用只读临时副本，正式 Profile 和 Obsidian Vault 不在数据操作范围内。
