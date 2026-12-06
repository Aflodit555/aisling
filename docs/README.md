# 项目文档

当前项目版本为 **v0.4.0**。功能变更和验证范围见 [CHANGELOG](../CHANGELOG.md#v040)，安装与启动见 [README](../README.md)。

## 使用指南

- [Desktop Awareness](autonomous-speaking.md) · 首次授权、窗口和网页观察、播放识别、模型传输及关闭方式。
- [Windows Desktop host](desktop-host.md) · 源码构建、开发与构建版启动、Profile、版本标题和测试。
- [Memory](memory.md) · 跨会话召回、Note v2、统一 Profile、恢复和擦除。
- [Obsidian Mirror](obsidian-memory-mirror.md) · Vault 配置、受管文件和数据边界。

## 开发参考

- [Worker 首次准备与刷新](memory-development-runtime-alignment.md#首次准备-worker) · 固定依赖与 Windows Worker 准备步骤。当前 Profile 规则见 [Memory](memory.md#profile-与启动)。
- [Context 与持久化](context-phase-one.md) · 会话历史、模型上下文和持久化的设计依据。
- [模型思考策略](consciousness-thinking.md) · 指定模型和请求路径的兼容策略。

## 历史工程记录

- [桌面自主观察](desktop-situation.md)、[本地诊断](desktop-diagnostics.md)与[短期情境认识预览](p2-minimal-loop.md)记录早期桌面实现。现行权限、界面和行为以 [Desktop Awareness](autonomous-speaking.md) 为准。
- [Memory 产品化审计](memory-productization-audit.md)、[Note v2 基线](memory-note-only-engineering-baseline.md)与[历史 Memory 验证](research/memory-validation.md)记录当时的流程、故障和真实模型样本。
- [Profile 统一记录](memory-v0.4.0-p2-profile-unification.md)、[Reflection 审查](memory-v0.4.0-p4a-reflection-review.md)与[退役记录](memory-v0.4.0-p4b-reflection-retirement.md)保留备份、迁移和删除责任的依据。
- [v0.3.9 发行说明](release-v0.3.9.md)和[当时的验证](release-v0.3.9-validation.md)保留上一发行节点。早期实验结果与本版的验证分开记录。
