# Project Aisling · P3.1 观察记忆运行修复

## 原因与修复

此前实测的直接阻断点是 Main 的观察记忆授权检查。第二轮隔离 Profile 缺少 `memory.observation` 及授权 ID。普通对话 Formation 和桌面主动发言有各自的准入，因此可以正常工作。历史日志无法确定授权当时是否点击、保存失败、撤销或被覆盖。 [运行故障审计](perception-memory-runtime-failure-audit.md) · [P0 审计](perception-memory-p0-audit.md) · [P1 实现](perception-memory-p1-implementation.md) · [P2 实现](perception-memory-p2-implementation.md) · [P3 验证](perception-memory-p3-validation.md)

- 设置页的授权和撤销通过专用 IPC 进入 Main。Main 校验发件窗口、落盘前置开关、桌面感知许可及界面提交的 Chat 路由。授权 ID 由 Main 在显式操作后生成，与路由一起原子写入当前 Profile；撤销仍走既有观察证据擦除流程。设置页直接显示 Main 回读的状态，并单独报告保存或状态读取失败。 [Main 授权](../../apps/stage-desktop/desktop-app.cjs#L577) · [存储事务](../../apps/stage-desktop/desktop-store.cjs#L71) · [设置页](../../apps/stage-web/src/pages/settings/memory.vue)
- 普通配置保存以盘上授权为准。旧 Renderer 快照无法删除授权、恢复已撤销的授权或写入新的 ID。Chat 路由改变时旧授权作废，只保留重授权提示所需的标记；切回原路由也需要重新同意。此行为修复了可以复现的陈旧快照覆盖风险。上一轮 Profile 的授权缺失原因仍然未知。 [配置合并](../../apps/stage-desktop/desktop-app.cjs#L594) · [Electron 回归](../../apps/stage-desktop/note-formation-electron.test.cjs)

## 诊断与真实 Windows 运行

沿用 `AISLING_DESKTOP_DIAGNOSTICS=1` 和 `.local/desktop-awareness-diagnostics.jsonl`。新增的 `observation-stage` 每批约两秒，字段包括会话、时间、阶段、原因码和计数。覆盖授权、入口、来源绑定、UIA 摘录、聚合、候选写入和过期、任务登记和派发、请求开始和失败、模型空结果、解析或合同拒绝、取消和 Note 提交。当前任务登记与派发由同一次账本更新完成，两项计数不能相加。Provider 的 `started` 表示开始调用 Provider 方法；是否收到模型结果需要同时核对 `result`、失败码或账本。期间统计缺少的末尾事件可能还在缓冲区。阶段日志只存数值和受限原因码。 [Main 统计](../../apps/stage-desktop/desktop-app.cjs#L78) · [聚合](../../apps/stage-desktop/desktop-observation-memory.cjs) · [任务与写入](../../apps/stage-desktop/note-formation.cjs)

2026-12-13 01:33:04（北京时间）启动 Electron 44.4.3 的实际应用入口，Main PID `38292`，加载构建版 `aisling://stage/`。独立 Profile 为 `.local/p31-runtime-20261213-013303`，仅沿用旧隔离 Profile 的 Chat 配置和桌面感知许可，启动时开启 Desktop Awareness、Memory、Formation 和 Recall。Chat 使用既有阿里云 MaaS `qwen3.8-flash`。本次隔离配置禁用了 Jev、语音及 Obsidian 镜像，没有复制既有对话和数据库。打开只含合成文字的 Windows 记事本 `Atlas Rendering Notes.txt` 供授权后采集。

以下统计来自该真实 Electron 会话，截点为 01:38:49。尚未收到用户在此实例上的授权，配置仍无授权 ID。

| 阶段 | 实测结果 |
| --- | --- |
| Native 成功读取 | 343 次，244 次有 UIA 文本，99 次为空 |
| Main 来源绑定 | 246 次成功，97 次拒绝，其中 96 次身份不可用，1 次标题变化 |
| Main 观察入口 | 343 次，全部为 `not-authorized` |
| 有效观察与聚合候选 | 0 条进入授权后的文本提取或归并；真实授权后的有效率未知 |
| 持久候选 → Formation 任务 | 0 → 0；Profile 没有候选键，任务账本没有观察批次 |
| Provider → 有效认识 → 持久 Note | 0 → 0 → 0；无真实桌面 Note 可以展示 |
| 新会话 Recall | 无新观察来源可验 |

| 验收项 | 证据及结论 |
| --- | --- |
| A. 用户授权后 Main 确认可用 | 构建版设置页点击、IPC、Main 回读通过自动化；现场实例等待用户亲自授权 |
| B. 重启后权限有效 | Electron 进程重启的隔离回归通过；现场实例尚未完成重启验收 |
| C. 真实 UIA 样本进入归并器 | Native 读取及 Main 来源绑定已实测；授权后的归并入口尚未验证 |
| D. 持久候选 | 真实桌面未到达 |
| E. 调用现有 Chat Provider | 真实桌面未到达 |
| F. 写入真实观察 Note | 未形成 |
| G. 新会话以来源时间召回 | 现场尚无 Note 可验 |

## 回归与未决问题

- 构建、Stage Web 类型检查、Desktop 存储及 Formation 合同测试通过。Windows Electron 套件 4 项通过，包含新增真实设置页按钮、写失败注入、重启、路由变更、撤销，以及普通对话 Formation、Worker 写入与恢复。新增状态元素一度使既有 UI 测试选中错误提示节点，改为按目标文案断言后重跑通过。
- Stage Web 定向测试 31 项通过，其中观察测试用合成来源和已准备的真实 Worker 验证持久化、召回和擦除。以上测试的对话或模型输出使用夹具，未计入真实 Windows 采样后的模型及记忆结果。
- 有效授权后的 UIA 过滤率、候选派发与取消、模型质量及新会话时间归因仍待现场实测。本轮沿用既有采样阈值、模型提示和调度。

## 继续实测

已启动的隔离实例可直接使用。若需重启，先正常退出该实例，在项目根目录的 PowerShell 使用同一隔离 Profile。

~~~powershell
$env:AISLING_DEV_PROFILE = (Resolve-Path '.local/p31-runtime-20261213-013303').Path
$env:AISLING_DESKTOP_DIAGNOSTICS = '1'
pnpm.cmd start:desktop
~~~

1. 进入「设置 → 记忆」，核对 Chat 服务，点击「允许观察记忆」，等 Main 确认「观察记忆已开启」。
2. 把 `Atlas Rendering Notes.txt` 放在前台约 20 秒，期间仅操作该记事本。等待最多约 75 秒，让后台泵完成请求与写入。先核对候选、Provider 和写入统计，再测试 Recall。
3. 正常退出并用同一条命令重启，确认授权仍显示开启。新开会话，询问“Atlas 的渲染排查里你之前看见了什么？当时什么时候看到的？”对照 Note 实际采样时间和出处。
4. 在设置点击「关闭并删除观察记录」。保留普通记忆，核对历史屏幕认识已退出 Recall。

## Git

本轮在 `feature/perception-memory` 上从 `8b830d2` 开始。P0–P3 及此前未跟踪的运行故障审计保留。本轮本地检查点包含授权、诊断、回归测试和两份运行报告。构建产物、隔离 Profile、诊断日志及配置均在提交之外。`main` 引用为 `3d43f98cea8076184f13850b7183042a2c69a11c`。
