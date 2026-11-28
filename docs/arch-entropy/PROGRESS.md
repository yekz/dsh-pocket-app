# 架构降熵 · 进度账本

> 这是治理循环唯一的跨轮记忆。每轮第 1 步先读本账，再重扫、重排候选池。
> 基线 commit `a5b7213`（main 与 origin/main 一致）。工作分支 `arch-entropy-fresh`。

## 参数

| 项 | 值 |
| --- | --- |
| 仓库根 | `/Users/kezhong/projects/dsh-pocket` |
| 集成分支 | `origin/main` |
| 工作分支 | `arch-entropy-fresh`（从 a5b7213 新建） |
| 文档落点 | `docs/arch-entropy/` |
| 预算 | 24 轮 |
| 既有分支 | `arch-entropy`（386c317，陈旧 worktree）、`arch-entropy-work`（96fe64a，13 ahead / 3 behind main，12 批历史治理）——均保留不动 |

工作区原有 9 个他人未提交文件，侦察与基线均未触碰。

## 五指标基线（round 0，主 agent 亲自裁定）

| 指标 | 基线 | 测量方法 | 证据 |
| --- | --- | --- | --- |
| 模块循环依赖数 | 2 个 SCC | 自写静态扫描 + Tarjan（madge/pydeps 均不可用） | Kotlin `MainActivity↔NativeShell`、`TailcatUDPConnection↔IPStack`；JS/Rust 为 0 |
| 跨层违规数 | 0 | layering 守卫 + 严格复核（含 app、require、动态 import） | `node --test test/guards/layering.test.js` 5/5 PASS；唯一登记例外 `lib/web-rpc.js→client/api.js` |
| 公开导出面 | 1006 条 | 自写脚本，分语言计数 | `lib` 275、`lib.rs` 80、`proxy.mjs` 33、`settings.mjs` 32；>30 的三个模块 |
| 单概念实现数 | 20 概念中 17 个 >1 | 人工逐概念定位 | 最重：native 端点 28 处、PIN 10 处、relay 端口 6+ |
| 重复实现数 | 42 组 | 函数体哈希 + 字符串分组 | P0=6、P1=10、P2=17、P3=9；另有 8 组精确重复、21 对近重复、70 条重复字符串 |

裁定记录：recon-rules 报「覆盖率 gate 在 macOS 恒红」，主 agent 亲自跑 `npm run test:cov:gate` 得 exit 0，不复现，已弃用该结论。但确认分支 77.89% 低于基线 78.17% 仍判绿，因 `tools/cov-baseline.mjs:16` 的 TOLERANCE=0.5 造成实质泄漏。

## 概念清单（处数 >1 为候选）

native 端点 28 · relay 端口 6+ · 安装命令 6+ · token cookie 6 · PIN 8（round 1 由 10 降，剩 lib/index.js PIN_RE 等）· 3080/3081 5 · 布局键 5 · 预览扩展名 5 · 单图上限 5+3 · 通道名 5 · 版本号 4 · 移动端钩子 4+3 · 版本比较 3 · 通知类型 3 · 积分/关键词 2 · settings 路径 2

单源已收口：RPC 端点表 1（`client/api.js`，`lib/web-rpc.js` 跨层例外复用）、relay 帧格式 1（`lib/relay-protocol.mjs`）、LAN IP 1（`lib/ip.mjs`）。

`node tools/gen-contracts.mjs --check` 与 `node tools/audit-ssot.mjs --strict` 均 exit 0。

## 冻结点（默认只读，改动须在批次举证）

| 类 | 路径 |
| --- | --- |
| 公开 API | `package.json` exports、`bin/dsh-pocket.mjs` 参数、`lib/native/*` 端点、`client/index.jsx` 导出 |
| DB/schema | `lib/settings.mjs` settings.json、`lib/index.js` token/token-lan、`lib/credits-routes.mjs` keywords.json |
| 生成代码 | `lib/generated/contracts.mjs`、`client/contracts.generated.js`、`app/src-tauri/android/native/GeneratedContracts.kt`、`client/client.js`（唯一入库产物） |

## 文档落点与测试验收入口

- 文档落点：`docs/arch-entropy/`（本账 + FINAL.md + 各批次 ADR，格式随 `docs/方案/YYYY-MM-DD-中文标题.md`；项目无独立 ADR 目录）。
- 三层验证：项目自带测试 → characterization 快照 → 纯机械迁移。
- 主入口：`npm run check`（脚本语法 + 全量用例全绿）、`npm test`、`npm run test:cov:gate`、`npm run verify:ssot -- --quick`。具体读数以每次实跑为准，文档不写死数量。
- 原生层：`cd app/src-tauri && cargo test --lib`（240 个 `#[test]`，当前 CI 不跑）；Kotlin 无测试代码。
- 真机：`npm run test:local` 需 dsh web :3080 + 真实 relay；`adb devices` 有 `emulator-5554`。
- CI：`.github/workflows/test.yml` 只跑 `npm run check` + cov:gate；`release.yml` 手动触发。

## 候选池（round 0 首扫，按严重度排序，每轮重扫后重排，不冻结）

### P0（round 17 重扫，仅列未闭合项）
1. Rust 内嵌 JS 与 `app/src` 本机页 UI + 更新检查分叉：`shortModel`/`platformClass`/`modelLine`/`checkUpdate` 在 `app/src-tauri/src/lib.rs` 的 raw-string JS 与 `app/src/main.js` 各一份。**跨语言结构性障碍**：Rust 壳把 JS 内联进二进制，与 app/src 的 Vite 打包是两套体系，统一需重构注入机制 + 动 Tauri 构建流程。守卫 `drawer-session-row.test.js` 明确要求两处都保留。判定：不宜在自动循环收口，列入 FINAL 技术债。
2. `lib.rs:7882` layout key 字符串字面量：契约与 Kotlin 生成物都有 `LAYOUT_STORAGE_KEY`。Rust 侧要把 raw-string 内嵌 JS 改成 `format!` 注入需转义所有 `{}`，风险 >> 收益。判定：技术债，列入 FINAL。
3. ~~其余首扫 P0~~ —— 1（头部净化）round 2 证伪非缺陷；2（1009 背压）round 7 已合；3（端点跨语言）平行分支已合；4（生成常量绕过）round 5/6/11/12/13 全链收口；5（积分 TTL）语义不同降 P2；7（服务解析残留）round 11/12/13 全链收口。均已闭合或证伪。

### P1（round 17 重扫，仅列未闭合项）
1. CI 不跑原生测试：`cargo test --lib`（240 例，`tests.rs` 174 例纯逻辑）与 Kotlin 无 CI 入口。可行性已评估：`tests.rs` 不直接用 tauri GUI 类型，headless 可行；但 CI 需装 webkit2gtk 等系统库，**无法本机验证 GitHub Actions 环境**，只能靠 characterization。需用户决策是否接受此风险。
2. 真机测试内 `t.skip`（`test/local/lan-public-access.test.js:111,120,129`）：「无 LAN IP 环境降级」与铁律 21「不许降级成 skip」冲突，但删 skip 会让无 LAN 环境恒红，语义有争议。需用户决策。
3. 覆盖率容差 TOLERANCE=0.5：`tools/cov-baseline.mjs` 让 branch 77.89 < 基线 78.17 仍判绿。注释说明是 Node 小版本抖动容差，属有意设计。开放待确认里悬置，需用户决策。
4. Android 双向 import 环（MainActivity↔NativeShell、宽口径 55 模块 SCC）：Rust/Kotlin 跨语言，改动面大且涉及原生壳启动。列入 FINAL。
5. 铁律 12/22 冲突：安全复核行判据全绿仍挂未开始，文档/待办语义问题，需用户裁定待办状态。
6. ~~其余首扫 P1~~ —— PIN 文案（round 1/8/9/15/16 全链收口）、SSOT 口径分裂（round 5 收口）、分层守卫盲区（round 4 收口）。均已闭合。

### P2
待办断表（`待办.md:42`）、PITFALLS 编号重复（5.13/5.14）、CHANGELOG 停在 2.12.0（现 2.12.11）、文本守卫 329/339 靠 readFileSync、导出面 >30 三模块、工具函数重复 8 组、版本比较 4 份、CLI/lib WSL 选卡分叉、advanced 分支散在两处。

### P3
历史快照留树、发版记录命名不齐、测试命名批次残留（`low-*`/`mid-*` 26 个）、Kotlin 双份镜像、陈旧注释 `app/src/ipc-fetch.js`。

## 前三批计划（点火时承诺，进循环后每轮重排）

1. **native 端点单源**：改 `contracts/domains/protocol.json`、`tools/gen-contracts.mjs` 及 lib/Rust/Kotlin 消费方。验 `gen:contracts --check`、`audit:ssot --strict`、`npm test`、`cargo test --lib`。
2. **PIN 文案与校验统一**：改 `client/pocket-locales.js`、`lib/index.js`、`bin/dsh-pocket.mjs`。验 `pin.test.js`、`pin-copy.test.js`、`npm test`。
3. **relay/Tailcat 头部净化与 1009 协议合并**：改 `lib/relay-headers.mjs`、`lib/tailcat-forwarder.mjs`、`lib/relay-client.mjs`、`server/relay.mjs`。验 `relay-headers-parity.test.js`、`relay-e2e.test.js`、`npm test`。

## 已合批次

### round 1 · PIN 事实单源（已合，独立复审 PASS）

- 改动：`client/pocket-locales.js` resetBody zh/en 自动密码位数 8→16；`bin/dsh-pocket.mjs` 的 `MIN_PIN_LENGTH` 改引生成物 `MIN_LENGTH`；`test/guards/pin-copy.test.js` 补 2 个守卫；重建 `client/client.js` 产物。ADR-001 记录决策。
- 三分区各自提交后串行合并：A `e1df487`、B `e07c4bc`、C `89d0b73`，合入提交 `45c9a54`/`41ee512`/`e84fca4`；账本修复 `db32504`、产物 `e066d35`。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面按文件作用域不变（locales 3、cli 5 前后一致）、PIN 概念实现处 10→8（消除 locales 两处硬编码）、重复实现数 42→42。批次未碰 Kotlin/分层/生成物。
- 验证：`npm run check` exit 0（全量用例绿）；pin-copy 6/6、ssot 13/13、cli-auth 7/7；`gen:contracts --check` 与 `audit:ssot --strict` 均 exit 0。独立复审子 agent 判定 PASS，0 阻塞项。
- 删除：无。
- 合后修复：账本原写死用例数触发 ssot 守卫，已改为不写数字；client.js 随文案重建。
- 环境处置：治理 worktree 与三个分区 worktree 从 `.agents/worktrees/`（路径含 `/.agents/`，触发 check.test.js 的环境断言）迁到 `/private/tmp/dsh-arch-entropy-fresh` 与主仓同级。commit `e066d35`。

## 已确认 ADR

- `ADR-001-PIN事实单源.md`（round 1）：PIN 事实唯一来源是 `contracts/domains/pin.json`，经生成物导出；文案位数与 CLI 最短长度都必须引用生成值。后续轮次照此执行。

## 开放待确认

- 启动基线选 `origin/main` 而非 `arch-entropy-work`（后者有 12 批历史治理，13 ahead / 3 behind）。用户已在点火批准中确认「两支保留不动，从当前 main HEAD 新建」。
- 覆盖率 TOLERANCE=0.5 是否保留：属 P1 修复项，需确认「只升不降」口径后再改。
- 复审残留（非阻塞，下轮候选）：守卫只切片 `resetBody`，把「随机 8 位」写进 `resetDone` 或 `resetIntro` 仍可绕过；ssot 文档计数正则漏掉本账的「240 个 #[test]」。
- `lib/index.js` 的 `PIN_RE` 硬编码 `{8,64}` 未收敛（该文件有他人 WIP，按协作铁律本批不碰）。
- **复发坑（round 1、round 3 各一次）**：在 `docs/arch-entropy/PROGRESS.md` 写「N tests / N 个用例」会触发 `test/guards/ssot.test.js` 的「文档不写死测试数量」守卫。记账只写「全量绿」，具体读数放聊天汇报，不进文档。两轮都当场修复，无遗留红灯。
- ~~P0-4 运行时残留~~ —— round 6 已合：`lib/proxy.mjs` 的 TOKEN_COOKIE / LOGOUT_PATH 改为 import 契约生成物，5 个守卫口径同步。非阻塞残留：`server/nginx-pocket.conf` 的 `$cookie_dsh_pocket_token` 属部署配置，由 `relay-deploy-config.test.js` 绑定生成值，契约漂移会让它红。

### round 2 · HTTP JSON 响应助手单源（已合，独立复审 PASS）

- 改动：新建 `lib/http-json.mjs` 导出 `sendJson(res,status,body)`；六个消费方（archive、native-new-session、native/{attachment,cancel,queue,send}）删除本地同签名定义并改 import；新增守卫 `test/guards/http-json-single-source.test.js`；联动更新 `test/guards/native-image-disk-cache.test.js` 的 no-store 断言到共享助手。ADR-002 记录决策。
- 三分区各自提交后串行合并：A `6ba9300`、B `811e957`、C `3c783f3`，合入 `6fbee3b`/`22fdd91`/`dac7a78`；守卫联动 `7de0bf6`；防回归加严与 ADR 修正另提交。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面 993→994（生产源码 +1，新模块 sendJson）、重复实现数 42→42（sendJson 组 6→1，但总组数因其它未动保持）、单概念实现数「HTTP 响应助手」6→1。函数体去空白规范化 MD5 `39602f56fe2fe11cf6c1eed61b37e7d9`，六份与模块一致。
- 验证：`npm run check` exit 0（生产 2903 绿/0 红）；新守卫 9/9（加严后），gen:contracts --check 与 audit:ssot --strict 均 exit 0；跨层 0。独立复审 PASS，0 阻塞项。
- 删除：六个消费方各删一份本地 sendJson 函数体。
- 防回归加严：守卫覆盖箭头/函数表达式变体、断言消费方实际调用、校验 `res.end(JSON.stringify(...))`；变异测试注入箭头变体能触发 1 红。
- 复审残留（非阻塞，已处置或下轮）：R1 ADR 的 MD5 口径已修正为本账数值；R2 本记账即补；R3 守卫已加严；R4 另有 4 处同构助手（artifacts-diff/git-diff/credits-routes/tailcat-enroll-endpoint 的 send/json 函数，参数归一后与共享助手同构）不在 ADR-002 六方名单——ADR-002:9 全域措辞与六方验收口径不一致，下轮要么收窄措辞、要么另开批次迁移这 4 处。

### round 3 · JSON 响应助手全域口径（已合，独立复审 PASS）

- 改动：`lib/artifacts-diff.mjs:19` 与 `lib/git-diff.mjs:124` 的本地 `send(res,code,body)` 删除并改 import 共享 sendJson，19 处调用一比一改名；扩展 `test/guards/http-json-single-source.test.js` 消费方 6→8；新建 `test/guards/json-response-semantics.test.js` 钉住类二语义。ADR-003 记录分类决策。
- 三分区各自提交后串行合并：A `d3a8de7`、B `efcd10b`、C `c69c740`，合入 ` merge` 三提交；守卫加严另提交。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面 993→993（复审复核生产 export 380→380 不变，我先前记的 +1 是脚本把测试文件计噪声，作废）、重复实现数 42→40（消除 2 组同构 sendJson）、单概念「JSON 响应助手」消费方 6→8。
- 验证：`npm run check` exit 0（全量绿，通过/失败读数以实跑为准，文档不写死数量）；diff 测试、扩展守卫、类二守卫、layering 守卫均全绿；跨层 0。独立复审 PASS，0 阻塞项。
- 删除：两处本地 send 函数体。
- 防回归加严：新消费方本地助手断言覆盖 const/let/var + 箭头/函数表达式/async 变体；变异测试注入 `var send = (` 能触发该用例失败。
- 复审残留（非阻塞）：静态名单 + 子串匹配仍可绕过（改名 reply、注释冒充），建议下轮用全仓 AST 扫描替掉静态名单。
- 新发现（防下轮误判）：`lib/artifacts.mjs:625` 的 `send(res, code, body, headers = {})` 有第 4 参数 headers 且 body 可为字符串直通，既非类一（三参数无额外头）也非列明的类二，属「类三：headers 可变」。不迁、不在三方/八方名单。

### round 4 · 分层守卫纳入 app/src（已合，独立复审复核 PASS）

- 改动：`test/guards/layering.test.js` 的 LAYERS 纳入 `app/src` 并加横向依赖规则；新增 `test/guards/app-layering.test.js` 钉住 `tests.rs` 的 include_str! 例外与 lib 不反向依赖 app/src；`docs/ARCHITECTURE.md` 与 `AGENTS.md:103` 同步覆盖说明。ADR-004 记录决策。
- 三分区各自提交后串行合并：A `717c626`、B `7841e0b`、C `69f2bcc`。
- 首轮复审 NO-GO 两项，当场修复后复核 PASS：① SSOT 文档漂移（AGENTS.md/PROGRESS.md 仍自述旧盲区），已改当前态；② app-layering 守卫按行匹配漏掉多行与动态 import，改为全源码 stripComments + 跨行正则，变异测试确认多行/动态 import 触发失败、纯注释不触发。
- 五指标前后：循环依赖 2→2、跨层违规 0→0（守卫覆盖面扩大，实测无违规）、导出面 993→993（脚本含测试噪声）、重复实现数 40→40、单概念不变。本批价值在防回归能力提升，非数字变化。
- 验证：`npm run check` exit 0（全量绿）；layering 6/6 + app-layering 2/2；严格跨层扫描 0 违规；SSOT 全绿。独立复审复核 PASS，0 残留。
- 删除：无。
- 联动：round 1-4 治理成果于 2026-11-28 随 0.3.276 发版合入 main（`e65fc98`）并推送；治理分支已 fast-forward 到 main。

### round 5 · SSOT 文档口径统一（已合，独立复审 PASS）

- 改动：`docs/ARCHITECTURE.md` §5 归属表 5 行真源改为契约源+生成物，未契约化项标注；`AGENTS.md:28` 铁律 3 删去枚举式绝对断言；新建 `test/guards/ssot-doc-alignment.test.js` 钉住文档归属与契约键一致。ADR-005 记录决策。
- 三分区各自提交后串行合并：A `c2e3a29`、B `095d947`、C `97c1ca1`，合入三 merge 提交；守卫修复与加固另提交。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面不变、重复实现数 40→40、单概念实现数不变。本轮量化指标「归属表契约化事实标注准确率」由 1/5 → 5/5（复审逐条核实 ports.upstream/ports.proxy/tokenCookie/pin 四键均真实存在于契约，PIN_RE/COOKIE_MAX_AGE/端口重试确实未契约化）。
- 验证：`npm run check` exit 0（全量绿）；新守卫 11/11、文档守卫 22/22；独立复审 PASS 0 阻塞。复审给 2 条守卫盲区观察，当场加固：① LIB_ONLY_SOURCE 恢复反引号兼容；② 新增「归属表声称的契约键必须真实存在」用例。变异测试：改回 lib-only、改回旧铁律措辞、删未契约化标记、声称 PIN_RE 来自契约——四种变异均触发对应用例失败。
- 删除：无。冻结点（contracts/、生成物、运行时代码）未碰。
- 联动：round 1-4 已随 0.3.276 发版合入 main 并推送；治理分支已 ff 到 main，round 4 记账已补录。

### round 6 · 运行时常量收敛到契约（已合，独立复审 PASS）

- 改动：`lib/proxy.mjs` 的 TOKEN_COOKIE / LOGOUT_PATH 从字面量改为 import `lib/generated/contracts.mjs` 的生成常量；5 个守卫（ssot、relay-contract、client-contract-ssot、line-relay-port、relay-deploy-config）口径从「读 proxy 字面量比对等值」改为「断言 proxy 引用生成常量、与契约/client/Kotlin/nginx 同源」。ADR-006 记录决策。
- 三分区各自提交后串行合并：A `23f2a0e`、B `3f54bee`、C `a09c041`，合入三 merge 提交。合后回测发现 2 处联动遗漏（line-relay-port、relay-deploy-config 仍读字面量），当场修复并单独提交 `aa47221`。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面不变、重复实现数 40→40、单概念「cookie 名实现处」2→1（契约生成物唯一，proxy 引用）。生成值 `dsh_pocket_token` / `/__dsh-pocket/logout` 与原字面量逐字相同，运行时行为不变。
- 验证：`npm run check` exit 0（全量绿）；proxy 测试、5 个受影响守卫、gen-contracts --check、audit-ssot --strict 全绿。独立复审 PASS 0 阻塞。变异测试：proxy 改回字面量、删 import、契约漂移不同步生成物——均触发对应守卫失败。
- 删除：proxy 内两处字面量定义。
- 冻结点未碰：contracts/、生成物内容、client、app 运行时均零 diff。

### round 7 · 背压关闭码单源（已合，独立复审 PASS）

- 改动：`lib/relay-protocol.mjs` 导出 `WS_BACKPRESSURE_CLOSE_CODE = 1009`；`lib/relay-client.mjs` 2 处、`server/relay.mjs` 3 处关闭码字面量改为引用该常量；新建 `test/guards/relay-close-code.test.js`（5 用例）钉住常量值与两端不写死字面量。ADR-007 记录决策。
- 三分区各自提交后串行合并：A `bbe5652`、B `683c0b6`、C `699b2e7`。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面 +1（relay-protocol 新导出常量）、重复实现数 40→40（关闭码实现处 5→1）、单概念不变。两端流管理差异（terminate vs close）保持独立，按「语义不同各自独立」。
- 验证：`npm run check` exit 0（全量绿）；新守卫 5/5、relay 子集 17/17；独立复审 PASS 0 阻塞。变异测试：client 改回字面量、server 改回 close(1009)、常量改 1011——三种变异均触发对应守卫与行为测试失败。
- 删除：两端共 5 处关闭码字面量（3 处注释描述按 ADR 保留）。
- 冻结点未碰：contracts/、生成物、client、测试里的 assert 1009 均未改。复审发现 ADR-007「6 处」计数与源码 5 处不符，已修正。

### round 8 · 自定义 PIN 长度边界单源（已合，独立复审 PASS）

- 改动：`lib/pin.mjs` 转出 `MIN_LENGTH`/`MAX_LENGTH`；`lib/index.js` 的 PIN_RE 从 `{8,64}` 改为 `new RegExp(...)` 构造，校验错误文案位数改插值；`ssot.test.js` 守卫改口径；`pin-copy.test.js` 补文案插值守卫。ADR-008 记录决策。
- 三分区各自提交后串行合并：A `e7de6e`、B `615200d`、C `d948b3c`。合后回测发现守卫只接受模板插值、不接受实际用的字符串拼接，当场修复 `558404c`；复审又发现模板插值兼容是纸面兼容（提取切片含不到反引号），再修 `3c12481`，变异测试确认拼接/模板两种写法均绿、写死 8–64 红。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面 +2（pin.mjs 转出两常量）、重复实现数 40→40、单概念「自定义 PIN 长度边界实现处」2→1。行为等价实测 7 组用例全 EQ，字符表 `[a-zA-Z0-9]` 未变。
- 验证：`npm run check` exit 0（全量绿）；pin 测试 18/18、ssot 13/13、pin-copy 7/7；独立复审 PASS 0 阻塞。变异测试：PIN_RE 改回字面量、文案改回写死、删 pin.mjs 转出——三种均触发对应守卫失败。
- 删除：index.js 内 `{8,64}` 字面量与写死文案。
- 冻结点未碰：contracts/ 与生成物零 diff。
- 新发现（防下轮误判）：client 侧仍有同事实硬编码——`client/index.jsx:516-517` 的 `minLength:8/maxLength:64`、`client/pocket-locales.js:78,205` 的「8–64 位/8–64 chars」提示、`lib/proxy.mjs:584` 登录页 `minlength="8" maxlength="64"`。这些在基线已存在、本批未新增；client 已有 `contracts.generated.js` 可用，无需反向 import lib。改 client/index.jsx 后须重建 client.js（铁律 8）。建议单独批次。

### round 9 · 自定义 PIN 长度边界 UI 层单源（已合，独立复审 PASS）

- 改动：`client/api.js` 从 contracts.generated.js 转出 MIN/MAX_LENGTH；`client/index.jsx` 输入框属性与注释、`client/pocket-locales.js` 中英提示文案、`lib/proxy.mjs` 登录页属性都改用常量；重建 `client/client.js`。ADR-009 记录决策。承接 ADR-008。
- 三分区各自提交后串行合并：A `a7063f`、B `b2584a`、C `b90aa6`。合后回测发现守卫笔误（未定义变量 loginInputLine）当场修复；产物重建单独提交。复审发现 `lib/settings.mjs:251` 注释仍写 8–64，按铁律 7 改为引用契约。
- 五指标前后：循环依赖 2→2、跨层违规 0→0（client 仍不 import lib，仅指向生成物门面）、导出面 +2（api.js 转出两常量）、重复实现数 40→40、单概念「自定义 PIN 长度边界实现处」在 UI 层 3 处收敛到契约。
- 验证：`npm run check` exit 0（全量绿）；pin-ui-bounds 14/14、proxy 44/44、分层 6/6、产物新鲜度 2/2；独立复审 PASS 0 阻塞。复审实测契约 minLength 改 6 后：基线 UI 层不跟随（输入框拒 6 位、文案写 8–64），HEAD UI 层跟随。四种变异（index.jsx/locale/proxy/api.js 改回写死或删转出）均触发对应守卫失败。
- 删除：UI 层四处写死的 8–64 边界字面量。
- 冻结点未碰：contracts/ 与三端生成物内容零 diff；client/client.js 随源码重建。
- 复审非阻塞观察（下轮参考）：守卫与 `test/proxy.test.js:631` 钉住当前值 8/64，契约改值需同步更新；`pocket-locales.js` 直连生成物而 `index.jsx` 走 api.js 门面，路径略不一致但不影响正确性。

### round 10 · ID 校验助手单源（已合，独立复审 PASS）

- 改动：新建 `lib/id-validator.mjs` 导出 `isValidId`/`MAX_ID_LENGTH=200`；`lib/archive.mjs` 的 `validSessionId` 与 `lib/native-new-session.mjs` 的 `validWorkspaceId`/`validAgentPreset` 保留具名导出改为薄包装 `return isValidId(value);`；新建 `test/guards/id-validator-single-source.test.js`。ADR-010 记录决策。
- 三分区各自提交后串行合并：A `c6775be`、B `be1029a`、C `66732e2`。合后守卫 22/22、check 全绿，无需额外修复。复审后修正 ADR-010 措辞（行为等价由行为用例保证，不加脆弱的文本断言）。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面 +1（id-validator 两个导出）、重复实现数 40→39（ID 校验组 3→1）、单概念「ID 校验实现处」3→1。
- 验证：`npm run check` exit 0（全量绿）；新守卫 22/22、archive 5/5、native-new-session 全绿；独立复审 PASS 0 阻塞。复审实测长度漂移：基线只改一处 200→64 会导致三处校验行为分叉，HEAD 只改 MAX_ID_LENGTH 一处即可。四类变异（archive 改回内联、native 删 import、isValidId 去控制字符判断、包装改 const）均触发对应守卫失败。45 组行为对比 0 mismatch。
- 删除：三处内联的完整 ID 校验逻辑与重复正则。
- 冻结点未碰：contracts/ 与生成物零 diff。
- 复审非阻塞观察：`lib/native-new-session.mjs:89` 的 sessionId 健全性检查无 200 上限、失败走 502，语义不同，判 ADR-010 范围外未改。

### round 11 · 服务解析兜底单源（已合，复审 NO-GO 修复后 PASS）

- 改动：`lib/live.mjs`、`lib/archive.mjs`、`lib/sessions.mjs` 的无保护本地服务解析（4 处）改用 `lib/native/service.mjs` 的 `serviceOf(ctx)`（吞 ctx.get 与 ctx[name] 两道 inject 异常）；新建 `test/guards/service-resolution-single-source.test.js`。ADR-011 记录决策。
- 三分区各自提交后串行合并：A `fd301a2`、B `f6ef8b2`、C `bd44435`。首轮复审 NO-GO 一项：`native/service.mjs:6-8` 注释「与 live 里另写一份的不同」已失效（铁律 7/18），当场改注释并修正 ADR 计数，复测守卫 14/14、check 全绿。
- 五指标前后：循环依赖 2→2、跨层违规 0→0（lib→lib/native 向下，守卫 6/6）、导出面不变、重复实现数 39→39（服务解析实现处 5→1，属同组内部收敛）、单概念「服务解析实现处」5→1。
- 验证：`npm run check` exit 0（全量绿）；新守卫 14/14、live 54/54、archive/sessions 36/36、分层 6/6；复审行为实测：ctx.get 抛 inject 时，基线 live/archive/sessions 冒泡异常，HEAD 全部回兜底（registry-unavailable、available:false、[] 等）。三种变异（live 改回本地、archive 删 import、serviceOf 去 try）均触发对应守卫失败。Deletion Test：拿掉抽象需复制约 34 个 try/catch，复杂性扩散，保留。
- 删除：4 处无保护的本地服务解析实现。
- 冻结点未碰：`native/service.mjs` 实现本身零 diff（仅注释），contracts/ 与生成物零 diff。
- 复审残留（非阻塞，下批候选）：仍在范围外的无保护解析——`lib/index.js:351` hostArtifactsSource 本地 svc（resolveCurrentSession 等在 throwing ctx 下 THROW）、`:623` changesDiff 内联 svc（外层 try 接住，低优先）、`lib/web-rpc.js:136` fileReadRoots 本地 svc（外层 try 接住）、`lib/native-new-session.mjs:75` 裸 ctx.get('sessionController')（THROW 冒泡）。守卫 CONSUMERS 只列三文件，覆盖不到这些。

### round 12 · 服务解析残留收口（已合，独立复审 PASS）

- 改动：`lib/index.js`（hostArtifactsSource + changesDiff 两处）、`lib/web-rpc.js`（fileReadRoots）、`lib/native-new-session.mjs`（裸 ctx.get('sessionController')）全部改用共享 `serviceOf(ctx)`；守卫 `service-resolution-single-source.test.js` 的 CONSUMERS 由 3 扩到 6。ADR-012 记录决策，承接 ADR-011。
- 四分区各自提交后串行合并：A `a463213`、B `391876b`、C `74f47ad`、D `26936c6`。合后守卫全绿，无需修复实现。复审后收窄守卫 import 路径（6 个根层消费方只接受 `./native/service.mjs`，不接受不存在的 `./service.mjs`）、把 ADR-012 精确行号改为函数名锚点。
- 五指标前后：循环依赖 2→2、跨层违规 0→0（web-rpc→client/api.js 唯一例外仍在，新增 lib→lib/native 向下、分层 6/6）、导出面不变、重复实现数 39→39、服务解析覆盖端点 3→6。
- 验证：`npm run check` exit 0（全量绿）；守卫全绿、index artifacts 46/46、web-rpc 39/39、native-new-session 25/25；独立复审 PASS 0 阻塞。复审行为实测：基线在 cordis Proxy ctx 下 hostArtifactsSource 三个方法 + 建会话端点 THROW 冒泡 inject 异常（§5.18 fatal 机制），HEAD 全部回兜底（空 id/空数组/null/503 controller-unavailable）；正常 ctx 逐字等价。三种变异（index 回退内联、web-rpc 删 import、native-new-session 回退裸 get）均触发对应守卫失败。
- 删除：4 处无保护本地服务解析（index 两处、web-rpc 一处、native-new-session 一处裸 get）。
- 冻结点未碰：serviceOf 实现本身零 diff，contracts/ 与生成物零 diff。
- 复审非阻塞观察（下批候选）：`lib/index.js:502-503` 的 desktopProfiles/desktopPnpm 裸 ctx.get（桌面环境探测、非端点取数，范围外）；守卫行为用例未覆盖 loadEvents/changesDiff/fileReadRoots（结构用例已覆盖）。

### round 13 · 桌面探测服务解析收口（已合，复审 NO-GO 修复后 PASS）

- 改动：`lib/index.js` 桌面探测两处 `ctx.get?.('desktopProfiles')`/`'desktopPnpm'` 改用共享 `serviceOf(ctx)`，判据 `!== undefined` → `!== null`（serviceOf 取不到回 null）；`test/plugin-home.test.js` 补 cordis Proxy throwing ctx 下 apply 不抛的红测；守卫新增 3 用例。ADR-013 记录决策，承接 ADR-011/012。
- 三分区各自提交后串行合并：A `323b54e`、B `448361e`、C `0335b00`。合后守卫 33/33、check 全绿，无需修复实现。复审 NO-GO 一项：ADR-013 把优先级顺序写反（写成 Electron > ctx > internals，实际 internals > Electron > ctx），当场改正并限定计数措辞。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面不变、重复实现数 39→39、桌面探测段落裸 ctx.get 由 2→0。
- 验证：`npm run check` exit 0（全量绿）；守卫 29/29、plugin-home 4/4、分层全绿；复审行为实测：cordis throwing ctx 下基线 apply() 抛 `cannot get property "desktopProfiles" without inject`（§5.18 fatal 机制），HEAD 正常完成且 status.desktop=false。判据陷阱实测：若留 `!== undefined`，null 会被误判为桌面（status.desktop=true），守卫与 plugin-home 均会红。三种变异（回退裸 get、判据改回 !== undefined、删 serviceOf import）均触发对应守卫失败。
- 删除：桌面探测两处裸 ctx.get 取服务。
- 冻结点未碰：serviceOf 实现零 diff，contracts/ 与生成物零 diff。
- 复审非阻塞观察：`lib/credits.mjs:245`、`lib/theme-patch.js:170` 的 ctx.get 有 try/catch 且非服务解析，ADR-013 范围外；plugin-home 新用例中和 ELECTRON_RUN_AS_NODE=1 但不中和 process.versions.electron（按设计，Electron 运行时本应判桌面）。

### round 14 · 数值清洗助手单源（已合，独立复审 PASS）

- 改动：新建 `lib/numeric.mjs` 导出 `finite`/`nonNegative`；`lib/native/session-stats.mjs` 与 `lib/round-summary.mjs` 删除本地同构副本改 import（前者只导入 nonNegative，后者导入两者）；新建 `test/guards/numeric-helpers-single-source.test.js`。ADR-014 记录决策。
- 三分区各自提交后串行合并：A `d1063b2`、B `f2048fa`、C `9fc5303`。复审 PASS 0 阻塞；收尾按复审建议收紧 session-stats 的未使用具名 import（只留 nonNegative）并让守卫按助手粒度断言。
- 五指标前后：循环依赖 2→2、跨层违规 0→0、导出面 +2（numeric.mjs 两导出）、重复实现数 39→38（数值清洗组 2→1）、单概念「数值清洗实现处」2→1。
- 验证：`npm run check` exit 0（全量绿）；守卫 21/21、round-summary 32/32、session-stats 19/19；独立复审 PASS 0 阻塞。两函数体 MD5 与基线一致（finite `5e734a5a...`、nonNegative `d9020e76...`），54 组行为等价。三种变异（恢复本地定义、删 import、负数折 0）均触发对应守卫失败。Deletion Test：拿掉抽象需写回 4 份定义，复杂性扩散，保留。
- 删除：两处本地 finite/nonNegative 副本；`count` 保留（round-summary 专属）。
- 冻端点未碰：`lib/native/*` 端点契约零 diff，contracts/ 与生成物零 diff。
- 复审非阻塞判定：`lib/credits.mjs:64` 的 numberOrNull 等近似候选语义不同（拒绝数字字符串、积分/面板域），ADR-014 范围外。

### round 15 · PIN 边界测试契约跟随（已合，独立复审 PASS）

- 改动：`test/guards/pin-ui-bounds.test.js` 的边界值断言改为从 `contracts/domains/pin.json` 读；`test/proxy.test.js` 的登录页长度断言改用生成物 `MIN_LENGTH`/`MAX_LENGTH` 拼接；新建 `test/guards/pin-bound-tests-no-hardcode.test.js` 元守卫钉住两测试不写死派生值。ADR-015 记录决策。
- 三分区各自提交后串行合并：A `36183b5`、B `b2fdd9c`、C `006bac4`。复审 PASS 0 阻塞；收尾按复审建议给元守卫补「proxy.test.js 从生成物导入两常量」断言（删 import 变异由元守卫命中）。
- 五指标：均为纯测试改动，循环/跨层/导出面/重复组/单概念实现数全不变。治理维度是「测试脆弱性」：契约值从 8 改 6 后，基线两测试误红、HEAD 跟随绿（主 agent 与复审各自独立实测，64/64 与 58 项对比）。
- 验证：`npm run check` exit 0（全量绿）；元守卫 7/7、pin-ui-bounds 14/14、proxy 44/44；三种变异（改回写死值×2、删 import）均由元守卫命中。断言强度未削弱（仍验导出值/渲染与契约一致）。
- 删除：两测试文件里写死的 8/64 正向期望值。
- 冻结点与运行时零 diff：仅 3 个测试文件变更，lib/client/app/contracts 未动。
- 复审非阻塞（下批候选）：`test/settings.test.js:124-126` 的 `/8–64 位/` 断言是同类残留；元守卫正则可被 `assert.ok(api.MIN_LENGTH === 8)` 绕过（成本低但本批未做）。

### round 16 · settings 测试契约跟随（已合，独立复审 PASS）

- 改动：`test/settings.test.js` 的 setCustomPin 用例把 PIN 长度边界派生值（非法输入夹具、错误文案正则、合法 PIN 夹具、长度断言）改为从生成物 MIN_LENGTH/MAX_LENGTH 读；元守卫 `pin-bound-tests-no-hardcode.test.js` 扩展覆盖 settings.test.js（+2 用例）。ADR-016 记录决策，承接 ADR-015。
- 两分区各自提交后串行合并：A `21d683e`、B `4055407`。合后元守卫 9/9、check 全绿，无需修复。规模裁量：本批仅 2 个互斥文件，按「文件数控制在能审完的量」拆 2 分区（凑 3 区会制造无意义改动）。
- 五指标：均为纯测试改动，全部不变；治理维度为测试脆弱性。契约 8/64→6/32 漂移实测：基线 settings.test.js 误红 1 例（7 位 PIN 在新契约下合法，旧断言仍期望拒绝），HEAD 全绿。断言强度未削弱（两侧 assert.equal 13 / match 1 / throws 4 完全一致）。
- 验证：`npm run check` exit 0（全量绿）；元守卫 9/9、settings.test 23/23；独立复审 PASS 0 阻塞。三种变异（恢复写死文案正则、恢复 repeat(65)、删 MIN_LENGTH import）均由元守卫命中。Deletion Test：回退后脆弱性与守卫盲区同时恢复，保留。
- 删除：settings.test.js 里写死的长度派生值与固定边界夹具。
- 冻结点与运行时零 diff：仅 2 个测试文件变更。
- 复审非阻塞残留：`test/settings.test.js:178-179` 出厂设置用例的固定 8 字符夹具（非边界断言，漂移下仍绿，ADR-016 明示允许）；`:155,185-186` 的 {16} 属 GENERATED_LENGTH，非 min/max 边界。

### round 17 · 重扫与候选池校准（无代码批次）

- 本轮重扫：五指标不变（循环 2 / 跨层 0 / 导出面不变 / 重复组 39 / 单概念不变）。`npm run check` exit 0（全量绿）；gen-contracts --check 与 audit-ssot --strict 均 exit 0；layering + app-layering 守卫全绿。
- 系统扫描：`/tmp/dupscan.mjs` 全仓 lib/ 函数体哈希比对，精确重复仅剩 1 组（`dropTimers` 2 份，闭包绑定、参数化后复杂性扩散，Deletion Test 不过，不宜合并）。至此函数体级复制粘贴重复已收敛。
- 候选池校准（本轮实质产出）：把首扫的过时条目按 16 轮治理结果改写为当前态——已闭合/证伪项标记删除，仅列未闭合的 P0 2 项、P1 5 项，并为每项标注「不宜自动收口」的具体理由（跨语言结构障碍 / 需用户决策 / CI 环境不可本机验证）。
- 判收敛：无适合在自动循环内安全闭环且可本机完整验证的候选。剩余项需用户决策或跨语言重构。治理成果（round 5-16）仍在治理分支，领先 main 113 提交，未合并、未发版。
- 下一步：向用户报告治理边界，请其决定剩余项处理方式（合并发版 / 处理需决策项 / 结束循环进 FINAL）。

### round 17（续）· 治理成果发版与重扫确认

- 用户确认「合并治理成果并发新版」。治理分支 round 5-17 合入 main（提交 `5d249f1`，无冲突）；因线上已有 0.3.277（另一会话发布），本版避撞发 0.3.278。
- 门禁：`npm run check` 3080/3080、`cargo test --lib` 240/240、`cargo check --target aarch64-linux-android` EXIT 0。APK sha256 `6bba5d90...`，线上 update.json 核验一致，已推 origin（`5cd42cc..eb4ccd0`）。模拟器原生 UI 与数据通道正常，截图受模拟器横竖屏元数据错位影响未完整捕获 WebView 正文，已如实记入 `docs/审计/2026-11-28-发版记录-0.3.278.md`。
- 治理分支已 fast-forward 到 main（`eb4ccd0`，0/0），账本与 ADR 随合并进入 main。
- 重扫确认：SCC 2 / 跨层 0 / 导出面不变 / SSOT 全绿；`/tmp/dupscan.mjs` 全仓 lib/ 函数体哈希比对，精确重复仍只剩 `dropTimers` 1 组（闭包绑定，参数化后复杂性扩散，Deletion Test 不过）。
- 判收敛：可自动闭环的重复/单源候选已耗尽。候选池剩余 P0 2 项（Rust 内嵌 JS 分叉、lib.rs layout key，跨语言结构障碍）、P1 5 项（CI 原生测试、t.skip、覆盖率容差、Android import 环、铁律 12/22，均需用户决策或跨语言重构）。无适合在自动循环内安全闭环且可本机完整验证的批次。
- 下一步：待用户裁定——处理需决策项 / 强行跨语言重构 / 结束循环写 FINAL 收尾。

round 17/24 · armed
