# AGENTS.md — dsh-pocket 工程契约

给在本仓库工作的 AI 与人看。读完这一页再动手；细节都在 `docs/`，这里只留入口与铁律。

## 0. 第一步：按任务读对应文档

| 你要做的事 | 先读 |
| --- | --- |
| 任何改动 | 本文件 §1、§4；[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| 找活 / 交付 | [docs/待办.md](docs/待办.md)（只列未完成） |
| 写 / 改测试 | [docs/testing/测试体系.md](docs/testing/测试体系.md) |
| 查一个怪现象 | [docs/CHANGE_CHECKLIST-PITFALLS.md](docs/CHANGE_CHECKLIST-PITFALLS.md) |
| 发版 / 装 App | [docs/部署/发版流程.md](docs/部署/发版流程.md) |
| 本机联调 | [docs/开发/本地联调.md](docs/开发/本地联调.md) |
| 认证 / 隧道 / 中转 | [docs/安全/](docs/安全/) 下两份审计 |
| 做大改 / 新方案 | [docs/方案/](docs/方案/) 里按日期命名的设计稿 |

## 1. 铁律

1. **先读再写，先规划再动代码。** 改动超过两个文件、或碰到认证 / 隧道 / relay / 构建流程，先在回复里列步骤与验证方式；不要边猜边改。
2. **测试先红。** 修 bug 先补一个当前会失败的 `node:test` 用例，再改实现让它转绿；新能力先写验收用例。测试跑不起来或只跑一部分，不算完成。
3. **SSOT：一个事实只有一个家。** 端口、路径、端点名、帧格式、密码规则等，定义在代码里一次，其他位置引用；文档只解释、不复制数字。归属表见 [ARCHITECTURE §5](docs/ARCHITECTURE.md)。`test/guards/ssot.test.js` 会拦住已知的重复。
4. **文档不复述代码，过时的结论直接改写。** 文档写「为什么」和「怎么判断」；函数签名、字段清单以源码为准，改了源码就顺手改引用它的文档。不在旧结论下面追加「更新：……」，也不保留“以前是这样”——历史在 git 与 PITFALLS 里。
5. **待办只留未完成。** 做完就从 `docs/待办.md` 删除，不写「已完成」；新疑点当场入表，状态只用 未开始 / 进行中 / 受阻 / 搁置。
6. **同一个坑踩两次，回写 PITFALLS。** 第二次遇到同一现象时，在 [CHANGE_CHECKLIST-PITFALLS](docs/CHANGE_CHECKLIST-PITFALLS.md) 加一条：现象、根因、判据/姿势。
7. **注释写当前态。** 注释描述代码此刻做什么；不要留「以前是 X，现在改成 Y」的考古（历史在 git 与 PITFALLS）。发现注释与行为不符，当场改注释——这类漂移本身就是 bug。
8. **产物不入库，唯一例外 `client/client.js`。** `dist/`、`*.apk`、`*.dmg`、`.app`、`update.json` 一律不提交；`client/client.js` 是 npm 包导出、必须随源码提交（改 `client/index.jsx` 后跑 `node client/build.mjs`）。
9. **提交前 `npm run check` 全绿。** check = 语法/产物不变量 + 全量测试（含 docs、分层、SSOT 守卫）。红灯不许提交，更不许发布。
10. **不新增免认证入口。** CLI 的 `--no-auth` 是显式自担风险开关，不能变成默认值、文档推荐或插件行为；新增监听面必须默认要求凭据。
11. **跨层 import 必须先登记。** 依赖方向见 §4；确需例外（目前只有 `lib/web-rpc.js → client/api.js`），先写进 ARCHITECTURE 的「跨层例外」，再加守卫白名单。
12. **碰认证、隧道、relay、自更新，先读安全审计**，并在待办里记一条待验证项（哪怕结论是「无需改」）。
13. **完成 = 代码 + 测试 + 文档，三样齐。** 缺任何一样都还在进行中；只改代码不补测试/文档的提交会被下一个人当成半成品。
14. **先调研、先回报、再动手。** 用户提需求后先把事实查清（读代码、跑命令、看真机读数），把结论和打算怎么验回复给他，再改代码；长任务中途要主动汇报进展，不能只闷头干到最后。
15. **覆盖率是棘轮，只升不降。** `npm run test:cov:gate` 低于基线即红（基线在 `tools/coverage-baseline.json`）；提升后跑 `node tools/cov-baseline.mjs --update` 并同步 [测试体系 §5](docs/testing/测试体系.md)。
16. **移动端样式 hack 只认稳定钩子。** 选择器用自有 `data-mobile-nav` / 宿主 `data-*` / class 后缀（`[class$=]`）三种，禁止直写构建哈希类名；每条宿主选择器上方写明依赖的结构与失效表现。规则与宿主升级检查清单见 [移动端样式钩子](docs/开发/移动端样式钩子.md)，`test/guards/mobile-css.test.js` 拦违规。

## 2. 命令速查

| 目的 | 命令 |
| --- | --- |
| 跑全部单测 + 守卫 | `npm test` |
| 带覆盖率跑 | `npm run test:cov` |
| 覆盖率棘轮（低于基线即红） | `npm run test:cov:gate`；提升后 `node tools/cov-baseline.mjs --update` |
| 真机冒烟（需 dsh web + cloudflared） | `npm run test:local` |
| 提交前总检 | `npm run check` |
| 重新打包设置页 | `node client/build.mjs` |
| CLI 直跑 | `node bin/dsh-pocket.mjs --public`（`--help` 看全部参数） |
| 装 / 更新插件 | `dsh plugin --profile web add dsh-pocket -w`（0.x 升版加 `--latest`） |
| 重启 dsh web | 见 [本地联调 §二](docs/开发/本地联调.md)，必须 detached，`nohup` 会被终端回收 |
| App 壳构建 | `cd app && npm run mac` / `npm run android`（环境变量见发版流程） |
| Rust 测试 | `cd app/src-tauri && cargo test --lib` |
| 自建 relay 部署 | `./tools/deploy-relay.sh --key ~/chonghuo.pem --run` |
| 推代码 | `git push origin main`（Gitee）；GitHub 镜像 `yekz` 按需 `git push yekz main` |

## 3. 环境事实（AI 从代码里推不出来的）

- **Node ≥ 22，纯 ESM。** `lib/`、`bin/`、`server/` 没有构建步骤；`client/` 用 esbuild 打成 CJS 包装产物。仓库没有 TypeScript 类型检查，`npm run check` 不含 tsc。
- **上游必须先跑起来。** `dsh web` 监听 `127.0.0.1:3080`；插件代理默认监听 `0.0.0.0:3081`，被占时自动顺延最多 10 个端口（`lib/service.mjs`）。
- **DSH 家目录**：`$DSH_HOME`（默认 `~/.dsh`），profile 通常是 `web` 或 `desktop`；插件装在 `<profile>/node_modules/dsh-pocket`。pocket 自己的状态在 `$DSH_HOME/dsh-pocket/`（`settings.json`、`token`、`token-lan`、`bin/cloudflared`）。
- **cloudflared**：优先用 `DSH_POCKET_CLOUDFLARED` 指定的可执行文件；否则从 GitHub / 镜像下载到 `$DSH_HOME/dsh-pocket/bin/`。Linux 上自动下载常失败，需手动装并在设置页填 `cloudflaredPath`。
- **真机测试不是 CI**：`test/local/` 需要本机 3080 与真实隧道，失败必须红灯，不许降级成 skip。
- **macOS 打包环境**（发版流程里写死）：`JAVA_HOME=/opt/homebrew/opt/openjdk@17`、`ANDROID_HOME=/opt/homebrew/share/android-commandlinetools`、`NDK_HOME=$ANDROID_HOME/ndk/27.0.12077973`；mac 与 android 构建不能并行。
- **远端**：`origin` = `git@gitee.com:yechonghuo/dsh-pocket.git`（主，HTTPS 无凭据，用 SSH）；`yekz` = `git@github.com:yekz/dsh-pocket.git`（镜像）。npm 包名仍是 `dsh-pocket`。
- **桌面端差异**：DSH Desktop 的 advanced 模式不支持手机访问；桌面环境里更新/重启被禁用（`lib/index.js` 用 Electron 特征识别，别再用已消失的 `desktopProfiles` 服务判定）。

## 4. 架构一句话

浏览器里的「手机访问」设置页与移动端适配（`client/`）通过 WebSocket RPC 调本机插件（`lib/`），插件把请求代理给 `dsh web`，并按需开 Cloudflare 或自建 relay 隧道；`bin/` 是等价的独立 CLI，`server/` 是部署在服务器上的 relay，`app/` 是 Tauri 壳。

```
app/ (Tauri 壳，只加载网页)
        │
client/ (浏览器包) ──WS RPC/HTTP──▶ lib/ (插件核心) ──HTTP──▶ dsh web :3080
        │                              │
        │                              ├─▶ cloudflared / relay-client ─▶ server/relay.mjs
        │                              └─▶ $DSH_HOME/dsh-pocket/*
bin/ (CLI) ──────────────────────────▶ lib/
tools/ (构建/部署/发布) ──允许──▶ lib/、app/
```

依赖只能向下：`bin` / `client` / `server` / `app` 不得被 `lib` 依赖；`server` 只允许 import `lib/relay-protocol.mjs`；`client` 不得 import `lib`。唯一的反向例外是 `lib/web-rpc.js` 复用 `client/api.js` 的 RPC 端点表，已在 ARCHITECTURE 登记并由守卫放行。

## 5. 代码约定

- ESM 语法；`lib/` 统一用 `.mjs`（`lib/index.js`、`lib/web-rpc.js` 是历史文件名，仍是 ESM）。
- 测试用 `node:test` 的 `test('中文行为描述', ...)` + `node:assert/strict`；一个用例只断言一个行为，失败信息写清楚期望。
- 测试文件与模块同名、kebab-case：`test/proxy.test.js` 对应 `lib/proxy.mjs`；跨模块契约放 `test/<主题>.test.js`；守卫放 `test/guards/`。
- 导出用具名导出，不用 default；内部函数不导出，除非测试需要（测试需要时优先抽纯函数到 `lib/`）。
- 注释与日志面向排障：写「为什么这样做」和「怎么判断」，中英双语仅限用户可见的报错/提示。
- 不引入新依赖除非标准库确实做不到；新增依赖要说明体积、维护状态与替代方案。

## 6. 需求处理流程

1. **定位**：先在 `docs/待办.md` 找对应条目；没有就补一条（现象 + 定位 + 判据），再开工。
2. **定验收**：把「怎么算好了」写成一条或多条测试断言；写不出来说明需求还没想清。
3. **写红**：补测试并确认它在当前代码上失败（贴失败输出）。
4. **实现**：最小改动转绿；顺手修掉同文件的注释漂移。
5. **全量验证**：`npm run check`；涉及真机/隧道的，补跑 `npm run test:local` 并按测试体系 §6 手工清单验收。
6. **收尾**：更新 `docs/ARCHITECTURE.md`（结构变了）、`docs/待办.md`（删已完成）、`docs/CHANGE_CHECKLIST-PITFALLS.md`（踩了第二次的坑）；发版按 `docs/部署/发版流程.md`。
