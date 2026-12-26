# dsh-mobile-plugin 算法参考说明

本目录记录 dsh-pocket 原生聊天数据面对 dsh-mobile-plugin 的算法参考来源。

- 来源：dsh-mobile-plugin
- 版本：0.5.82
- 上游许可：MIT（见同目录 LICENSE，Copyright (c) 2026 WNLUO）
- 本仓许可：MITNC-1.0（见仓库根目录 LICENSE）；不改动上游 MIT 声明。

## 参考范围

按 docs/superpowers/specs/2026-11-20-native-chat-data-plane-design.md §6.2，只参考核心算法与帧协议思路，不逐字拷贝源码：

| 上游模块 | 拆仓前路径（现归插件侧） | 改动 |
| --- | --- | --- |
| wire-cut.js 的帧切分 | lib/native/frames.mjs | 重写：删裁剪，保留 256 KiB 截断与 seq |
| live-steps.js 的五类聚合 | lib/native/steps.mjs | 抽纯函数：思考/工具/编辑/读取/代码 START→CONTENT→END |
| history-derive.js 的历史派生 | lib/native/history.mjs | 抽纯函数：全量派生，含 tool/reasoning |
| session-step.js 的单步详情 | lib/native/step-detail.mjs | 抽纯函数 |
| stats-collect.cjs + stats-ledger.cjs 的四项指标 | lib/native/stats.mjs | 抽纯函数：tok/s、缓存命中、上下文占用、窗口余量 |
| events.js 的订阅与回放思路 | lib/native/stream.mjs | 自写薄 SSE handler：心跳 + seq + Last-Event-ID 回放 |

## 不搬

上游的 E2EE 逐帧加密、设备凭据、配对体系、审批、工作流、Turn facts，以及 stream.js 的宿主私货主流程，均不搬。鉴权用本仓 PIN，事件源用 ctx.on('session/event')，计数用 lib/live.mjs。

## 保留版权

上游 MIT 版权声明与许可全文保留在本目录 LICENSE。保留原函数名便于与上游 diff。
