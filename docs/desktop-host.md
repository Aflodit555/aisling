# Desktop host

Windows Electron hosts the built Stage and its native integrations. See [Desktop Awareness](autonomous-speaking.md) for the observation and consent rules.

## 启动与构建

需要 Node.js 22.12+、项目锁定的 pnpm、CMake 3.25+、支持 C++23 的 MSVC 和 Windows SDK。首次克隆后准备源码和原生采集器。

```powershell
git submodule update --init
pnpm install --frozen-lockfile
cmake -S external/kernel_c -B external/kernel_c/build
cmake --build external/kernel_c/build --config Release
```

正常桌面入口需要完整、已准备的统一 Profile，以及用于 Note v2 的 Windows Worker。Profile 不完整时启动会拒绝使用该目录，以保护已有资料。参见 [Profile 与启动](memory.md#profile-与启动)及 [Worker 首次准备与刷新](memory-development-runtime-alignment.md#首次准备-worker)。当前从源码运行，没有通用首次安装流程或安装包。

| 命令 | 运行方式 |
| --- | --- |
| `pnpm dev:desktop` | 先启动本次 Vite 开发服务器，再启动 Electron。Electron 退出后，启动器清理本次开发服务器。 |
| `pnpm start:desktop` | 先构建 Stage，再由 Electron 从 `aisling://stage` 加载，无需常驻 Vite。 |
| `pnpm start` | `pnpm dev:desktop` 的别名。 |
| `pnpm dev` | 浏览器开发入口，地址为 `http://localhost:5174`。 |

两种 Electron 启动方式都从 `apps/stage-desktop` 加载同一入口。Stage 与桌面模式窗口的标题均读取 Electron 的 `app.getVersion()`，版本来自该目录的应用清单。

## 权限、采集与存储

- Electron 主进程校验来源、当前授权与请求证据。原生 Kernel 提供前台文本、Windows 媒体会话和活动信息。显式窗口观察通过 Windows UI Automation 和窗口捕获辅助程序取证。
- Stage 与桌面模式共用 Electron 选定的 Profile。正常开发与构建启动默认使用 Electron 原 `userData` 加 `-note-v2`，配置和会话保存在所选 Profile 的 `aisling-store.json`。两种入口都支持通过 `AISLING_DEV_PROFILE` 选择显式的隔离目录。
- Note v2、历史归档及擦除边界见 [Memory](memory.md)。浏览器入口使用 localStorage。
- 构建版协议提供 Web Search 和 Alibaba 语音转发。Alibaba 的 HTTP 与实时 WebSocket 传输在开发和构建版复用相应的服务端逻辑。

## 验证

```powershell
pnpm typecheck
pnpm test
pnpm build
pnpm test:desktop
pnpm --filter @aisling/stage-desktop test:smoke:prod
```

`pnpm test:desktop` 使用已准备 Worker 的独立副本。自动化和隔离冒烟覆盖授权、证据交付和宿主加载等路径。真实 Windows 窗口交接、采集质量、浏览器兼容性和远程模型结果仍需现场验收。
