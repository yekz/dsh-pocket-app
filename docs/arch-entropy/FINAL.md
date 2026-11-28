# 架构降熵 · 终局报告

- 仓库 `/Users/kezhong/projects/dsh-pocket`　主干 `origin/main`　预算 24 轮
- 实际执行 17 轮（round 1–16 各一个代码批次，round 17 重扫校准 + 发版），提前收尾
- 治理分支 `arch-entropy-fresh` 成果已合入 main 并发版 0.3.278；main HEAD `e963170`
- 收尾原因：自动循环内可安全闭环的重复/单源候选已耗尽；剩余项需用户决策或跨语言重构。用户于 round 17 后确认结束循环。

## 一、五指标前后对比

| 指标 | round 0 基线 | 终局 | 变化 |
| --- | --- | --- | --- |
| 模块循环依赖数 | 2 SCC | 2 SCC | 不变。两处均在 Kotlin/gen 镜像（`MainActivity↔NativeShell`、`TailcatUDPConnection↔IPStack`），未治理 |
| 跨层违规数 | 0 | 0 | 不变。守卫覆盖面扩大（LAYERS 纳入 app/src），仍零违规 |
| 公开导出面 | 1006 | 1006 | 净不变。新增共享模块若干导出，消费方删除对应内联定义，增减相抵 |
| 单概念实现数 | 20 概念中 17 个 >1 | 大幅收敛 | 见下表 |
| 重复实现数 | 42 组（其中精确重复 8 组） | 精确重复仅剩 1 组 | `dropTimers` 2 份，判定不宜合并（见第四节） |

单概念实现处的重点收敛：

| 概念 | 前 | 后 | 批次 |
| --- | --- | --- | --- |
| 自动 PIN 位数/文案 | 10 | 1（契约） | round 1/8/9/15/16 |
| cookie 名 | 2 | 1（契约生成物） | round 6 |
| 退出登录端点 | 2 | 1（契约生成物） | round 6 |
| JSON 响应助手 | 8 | 1（按语义分三类） | round 2/3 |
| 背压关闭码 | 5 | 1 | round 7 |
| 自定义 PIN 长度边界 | 3 | 1（契约） | round 8/9 |
| ID 校验 | 3 | 1 | round 10 |
| 服务解析 | 5+ | 1 | round 11/12/13 |
| 数值清洗 | 2 | 1 | round 14 |

## 二、治理域结论

16 个代码批次全部通过独立复审，无遗留红灯。按治理域归类：

- **契约单源域**（ADR-001/005/006/008/009/015/016）：PIN 全链、cookie、退出登录端点、SSOT 文档口径统一到 `contracts/domains/*.json`，服务端校验、CLI、UI、测试断言全部跟随契约。契约漂移实测（minLength 改 6）证明治理前会误红、治理后跟随。
- **共享助手域**（ADR-002/003/010/014）：HTTP JSON 响应、ID 校验、数值清洗按语义分类收口到共享模块，调用方全部迁移并加防回归守卫。
- **网络安全域**（ADR-004/007/011/012/013）：背压关闭码单源；分层守卫纳入 app/src；服务解析全链改用吞两道 inject 异常的 `serviceOf`，修复 cordis Proxy 下异常冒泡的 P0 缺陷。
- **防回归域**：每批配守卫 + 变异测试，确认守卫能发现对应回归；测试侧不再写死契约派生值。

## 三、未采纳方案及理由

| 项 | 方案 | 不采纳理由 |
| --- | --- | --- |
| relay/Tailcat 头部净化统一 | 合并 allowlist 与 denylist | round 2 核实为两条不同信任模型（经 nginx 权威重建 vs 打洞直连剥 cf-*），净化策略本应不同。非缺陷 |
| 积分 TTL 统一 | 合并 120s/10min/24h 三档 | round 2 核实为不同语义层（服务端缓存/账号补全/磁盘缓存），合并损害准确性 |
| 版本比较函数统一 | 合并 client/lib.rs/Kotlin 三份 | 语义不同：client 支持预发布后缀，Kotlin 仅数字段，lib.rs 内嵌 JS 又一份；跨语言无法直接共享 |
| `dropTimers` 提取共享 | 参数化两处 4 行函数 | 闭包绑定不同 timer 变量，提取后调用方要构造对象，复杂性扩散。Deletion Test 不过 |
| Rust 内嵌 JS 与 app/src 统一 | 共享 JS 产物注入 | 跨语言结构障碍：Rust 把 JS 内联进二进制，app/src 走 Vite 打包，两套体系；统一要动 Tauri 构建流程。守卫明确要求两处都保留 |
| `lib.rs` layout key 收敛 | raw-string 改 `format!` 注入 | 需转义所有 `{}`，风险远大于收益 |
| 自动更新/插件进程重启 | 收尾时执行 | 会影响用户正在用的会话，留给用户决策 |

## 四、待确认清单

交用户裁定，均未在自动循环内处理：

1. **CI 原生测试门禁**：`cargo test --lib`（纯逻辑用例）与 Kotlin 无 CI 入口。headless 可行，但 CI 需装 webkit2gtk 等系统库，无法本机验证 GitHub Actions 环境。需决定是否接受 characterization 风险并加入。
2. **真机测试 `t.skip`**：`test/local/lan-public-access.test.js` 的「无 LAN IP 环境跳过」与铁律 21「不许降级成 skip」冲突；删掉会让无 LAN 环境恒红。需裁定口径。
3. **覆盖率容差 0.5**：`tools/cov-baseline.mjs` 让低于基线 0.5 个百分点内判绿。注释说明是 Node 小版本抖动容差，属有意设计。开放待确认里悬置。
4. **Android import 环**：`MainActivity↔NativeShell` 及宽口径 55 模块 SCC，跨 Kotlin 原生壳，涉及启动路径。
5. **铁律 12/22 冲突**：安全复核行判据全绿仍挂未开始，待办语义需裁定。
6. **平行分支 `arch-entropy-work`**：含 12 批历史治理（native 端点契约化等），已记既成事实未重复劳动；其成果是否已全部进入 main 需另行核对。

## 五、产物与发版

- 16 个 ADR 位于 `docs/arch-entropy/ADR-*.md`，跟随合并进入 main。
- 账本 `docs/arch-entropy/PROGRESS.md` 记录每批改动、五指标前后、复审结论。
- 治理成果发版 0.3.278：APK sha256 `6bba5d90b673a40f040317d0805ee13b92970286f5aef2344839e1853c108061`，线上 update.json 核验一致，已推 origin。
- 分区 worktree 与临时目录在收尾时清理，分支与提交历史保留。
