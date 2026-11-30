# AGENTS.md — dsh-pocket-app

本仓是 DSH Pocket 的 App 仓，只含桌面与安卓客户端。插件与 relay 已拆到独立仓。

## 目录

- `app/`：Tauri 桌面壳与安卓原生 Kotlin 壳。
- `docs/`：架构、安全审计、方案、发版流程。
- `backup/`、`vendor/`：第三方源码与许可声明，保留不删。

## 铁律

1. 先读再写。改动超过两个文件或涉及认证、隧道、构建，先列步骤与验证方式。
2. 测试先红。修 bug 先补会失败的用例，再改实现转绿。
3. 生成物禁手改。Kotlin 常量来自协议包，不手改。
4. 发版前必须在本机模拟器实测通过。有无设备看 `adb devices`。
5. `npm run check` 全绿才提交。提交前 `git status` 核对，明确路径 add 与 commit。
6. 本仓测试只读本仓文件。插件与 relay 的测试归各自仓。

## 版本

本仓自己管版本，写在 `app/package.json`。它声明 `dshPocket.minPlugin`，即能接受的插件最低版本。
