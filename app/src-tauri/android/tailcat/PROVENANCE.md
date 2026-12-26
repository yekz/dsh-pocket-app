# tailcat-kotlin 来源说明

本目录是 [slopus/tailcat-kotlin](https://github.com/slopus/tailcat-kotlin) 的 vendor 副本。
用于让安卓 App 在包内直连 tailcat 隧道，不引入原生库、不增加 Maven 依赖。

## 来源

| 项 | 值 |
| --- | --- |
| 上游仓库 | https://github.com/slopus/tailcat-kotlin |
| 上游 commit | `705a8682c5ff954b8758f8fa9d91168e9d4612d1`（2026-11-14） |
| 上游版本号 | `0.1.0`（未发布到 Maven Central） |
| 许可证 | BSD-3-Clause，全文见同目录 `LICENSE` |
| 上游版权 | Tailscale Inc & contributors；slopus & contributors（Swift 与 Kotlin 移植） |

## 为什么不走 Maven 依赖

上游没有发布到 Maven Central（`repo1.maven.org/maven2/io/tailcat/` 返回 404），
只能用 `publishToMavenLocal` 或 vendor 源码。选 vendor 的理由：

1. 上游构建链要求 JDK 21 + Gradle 8.14.3，本项目构建链是 JDK 17 + Gradle 9.6.1。
2. vendor 后源码进 git，构建可复现，不受上游删库影响。
3. 库零第三方运行时依赖，vendor 不会引入依赖冲突。

## 做了哪些改动

平台文件合并后，本地还修改了超时与诊断记录。参见提交 `df2d3aec` 和 `ea2ceba5`。

上游是 Kotlin Multiplatform 工程，平台层拆成两个文件：

- `src/commonMain/kotlin/io/tailcat/platform/Platform.kt`（`expect` 声明）
- `src/jvmAndAndroidMain/kotlin/io/tailcat/platform/PlatformJvm.kt`（`actual` 实现）

本目录合并为单文件 `io/tailcat/platform/Platform.kt`：

1. 去掉 `expect` / `actual` 关键字（普通 Android 模块不需要多平台机制）。
2. **保留默认参数**。调用点依赖这些默认值，例如 `DerpMap.kt:131` 的 `stream.connect(host, port, true)` 只传 3 个参数、`NetworkTransport.kt:178` 的 `socket.receive()` 不传参数。删掉默认值会编译失败。
3. 保留 `Endpoint` / `RawDatagram` / `PlatformLock.withLock` 这三个纯 common 声明，它们原本和 `expect` 声明同文件。

## 丢弃了哪些文件

| 上游文件 | 丢弃理由 |
| --- | --- |
| `src/jvmAndAndroidMain/kotlin/io/tailcat/benchmark/TailcatBenchmark.kt` | 基准测试工具，核心协议不引用 |
| `src/commonMain/kotlin/io/tailcat/check/Main.kt` | 独立自检入口，核心协议不引用 |
| `src/androidMain/kotlin/io/tailcat/AndroidCheck.kt` | Android 冒烟入口，依赖 `check.main`，随上一项一起丢弃 |
| `src/linuxX64`、`src/linuxArm64`、`src/nativeInterop` | 只服务 Linux target，用 cinterop 链 openssl，Android 不用 |

保留 20 个 Kotlin 源文件。

## 与上游同步的方式

上游有新版本时，重新抓取上述两个 platform 文件与 commonMain，重做一次合并。
对比上游后逐项核对本地超时与诊断改动。

## 许可义务

BSD-3-Clause 要求源码分发保留版权声明与免责声明。`LICENSE` 已随源码入库。
二进制分发（APK）需在文档或「关于」页复现版权声明与免责声明条款。

## 已知限制

- 上游只在 API 36 验证过运行时。本项目 minSdk 是 24，API 24 未真机验证。
- `Platform.kt` 的 `parseDerpTlsMetadata` 要求 TLS 1.3 才返回元数据。API 24 通常无 TLS 1.3，DERP 会走普通握手（优雅降级，非失败）。
- 上游用 Kotlin 2.2.21 编译，本项目 kotlin-gradle-plugin 是 2.2.10。同为 2.2.x，实测可读。
