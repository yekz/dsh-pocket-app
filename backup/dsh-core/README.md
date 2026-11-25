# DSH 核心包改动备份（backup/dsh-core）

本目录保存「DSH 左侧会话列表行内进度条与子代理树」本次改动所碰过的原始文件、补丁源码与重打包工具。

## 零、一键应用（推荐）

```bash
node tools/apply-dsh-sidebar-patch.mjs            # 应用（已打过则直接退出）
node tools/apply-dsh-sidebar-patch.mjs --check    # 只体检，不改文件
node tools/apply-dsh-sidebar-patch.mjs --dry-run  # 生成补丁包到临时目录，不安装
node tools/apply-dsh-sidebar-patch.mjs --restore  # 用上次备份回退
node tools/apply-dsh-sidebar-patch.mjs --asar <app.asar 路径>
```

脚本自动完成：定位安装包 → 提取 `client.js` → 打补丁 → 重打包 → 校验 `MATCH=true` / `INTEGRITY_OK=true` → 备份 → 原子替换 → 安装后复核。补丁产物带版本号（`dspPatchRevision`），`--check` 会区分「未打补丁 / 已打补丁 / 旧版补丁」三种状态。备份落在 `original/app.asar.<sha8>.original` 与 `original/Info.plist.<sha8>.original`，清单是 `original/apply-manifest.json`，三者都被 `.gitignore` 忽略。

macOS 多一步（Windows 不需要）：Electron 按 `Contents/Info.plist` 的 `ElectronAsarIntegrity` 校验 asar 头哈希。重打包后必须把该值改成新包头哈希，否则启动直接白屏。脚本已内置这一步，手工做时用：

```bash
plutil -replace 'ElectronAsarIntegrity.Resources/app\.asar.hash' -string <新包头 SHA256> "DeepSeek Harness.app/Contents/Info.plist"
```

升级路径：旧版补丁没有版本号，`--check` 报「旧版补丁（需先 --restore 再应用）」。先 `--restore` 回退原包，再应用新版；直接重打会让注入段出现两份。

重启：**必须完整退出 DSH 再打开**。只按 Cmd+R 重载窗口不行——运行中的主进程还持有旧 asar 的偏移表，会按旧长度读新文件，界面直接坏掉。

## 一、目录

原始手工流程（Windows）保留如下，macOS 同样适用，只是 `app.asar` 路径改为 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar`，并补上上文的 `Info.plist` 哈希更新。改动目标是安装目录里的 `app.asar`（Electron 归档，原生工具读不了、asar 内路径不能用 Copy-Item）。

| 路径 | 内容 |
| --- | --- |
| `../../tools/apply-dsh-sidebar-patch.mjs` | 一键应用 / 体检 / 试打 / 回退脚本，见第零节 |
| `original/app.asar.<sha8>.original` | 一键脚本备份的原包；Windows 手工备份名是 `app.asar.original`。大小与哈希以备份文件为准，不写死 |
| `original/src/workspace.client.js.original` | 目标文件改动前原文（与当前安装版本一致），`@deepseek-ai/dsh-client-ui-workspace/lib/client.js` |
| `original/src/Rows.tsx.original` | 同包 TSX 源码（只读参考，运行时不用） |
| `original/src/Rows.module.css.original` | 同包样式（只读参考，运行时不用） |
| `original/src/tree.ts.original` | 同包投影类型与 SessionNode 定义（只读参考） |
| `work/client.js.current` | 从 asar 提取的目标文件（与 original 同内容，补丁输入） |
| `work/client.js.patched` | 打完补丁的目标文件（由 `repack/patch.mjs` 生成，SHA256 见它自检输出） |
| `work/app.asar.patched` | Windows 手工流程的重打包产物；macOS 一键脚本把补丁包写在临时目录，不落这里。大小与哈希以产物为准 |
| `repack/asar.mjs` | 自建 asar 读写工具（info / extract / pack / verify） |
| `repack/patch.mjs` | 补丁脚本：client.js.current → client.js.patched |
| `repack/sidebar-progress.js` | 补丁的唯一实现（纯逻辑，被 patch.mjs 内联进产物） |
| `work/probe.*.txt`、`work/*.client.js` | 调研期取样（数据形状、CSS、加载器），仅供追溯 |

`.gitignore` 忽略 `original/app.asar*.original`、`original/Info.plist*.original`、`original/apply-manifest.json`：单文件 209 MB，超过 Gitee 与常见 Git 托管的单文件上限。
两个大包留在本机磁盘即可，可回退性由「原版 client.js + 补丁脚本」保证——按下面第三节能从原版 client.js 重新生成完全相同的整包。

## 二、回退（30 秒）

优先用一键脚本回退（会同时还原 Info.plist）：

```bash
node tools/apply-dsh-sidebar-patch.mjs --restore
```

手工回退（Windows 示例）：

```powershell
Copy-Item 'E:\projects\dsh-pocket\backup\dsh-core\original\app.asar.original' 'D:\dsh\resources\app.asar' -Force
```

macOS 手工回退还要把 `Info.plist` 的 asar 头哈希改回原值。回退后必须完整退出并重开 DSH，不要只按 Cmd+R。

## 三、从原版 client.js 重新生成补丁包

```powershell
$node='C:\Program Files\nodejs\node.exe'
$r='E:\projects\dsh-pocket\backup\dsh-core\repack'
$w='E:\projects\dsh-pocket\backup\dsh-core\work'
& $node "$r\patch.mjs"
& $node "$r\asar.mjs" pack 'D:\dsh\resources\app.asar' 'dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js' "$w\client.js.patched" "$w\app.asar.patched"
& $node "$r\asar.mjs" verify "$w\app.asar.patched" 'dsh/node_modules/@deepseek-ai/dsh-client-ui-workspace/lib/client.js' "$w\client.js.patched"
```

`verify` 必须打印 `MATCH=true` 与 `INTEGRITY_OK=true`，否则不要安装。
安装＝把 `work/app.asar.patched` 覆盖到 `D:\dsh\resources\app.asar`，再重载界面。

## 四、环境事实（踩过的坑）

1. asar 内路径不能用原生 `Copy-Item` / `Test-Path`（报「找不到路径」）。读文件用 `D:\dsh\DeepSeek Harness.exe` + `ELECTRON_RUN_AS_NODE=1` 跑 node 脚本（asar shim 生效）；自己解析 header 时设 `process.noAsar=true`，但**不能**用带 noAsar 的进程列 asar 内目录（readdir 报 ENOENT）。
2. asar header 是 pickle：`[0..8)` 是 size pickle；header pickle 内依次为 `payloadLen`、`jsonLen`、JSON。`JSON.parse` 必须跳过前 4 字节长度前缀，否则报 `Unexpected token 'P'`。
3. 条目 `offset` 是**相对数据区起点**（`dataStart=12+payloadLen`）的偏移，不是文件绝对偏移。写成绝对偏移会让重打包后的包「header 里的哈希对、按 offset 读出来的字节是别人的」。
4. 目标文件全部带 integrity（整文件 SHA256 + 每 4194304 B 块 SHA256），改内容必须同时重算，否则 Electron 拒绝加载。
5. 界面刷新不会自动重载已加载的 bundle：`unlag_refresh` 只登记，重载要靠 Ctrl+R 或重启进程。

## 五、改动的可见面

只在「会话正在跑或等你回答」的行上增量渲染，其余行保持原生样子：

- 第一行仍是原生状态点、标题、时间。
- 新增第二行：`等你回答` 红三角（有则显示）、`任务 完成/总数`、`子代理 在跑/总数`、当前模型品牌图标 + 简化名。图标来自 `app/src/brand-marks.json`，打补丁时内联进 bundle；认不出的品牌回退到首字母色块。
- 分格进度条：一格一件事，完成格 `#29C258`、进行中格主题色、剩余轨道色；超过 14 格退化为连续条。
- 子代理树：只列在跑的，全部显示不折叠，每行带各自已进行时长与缩进折线；点节点打开子会话，点行其余位置仍打开父会话。

口径与样式来源＝安卓原生抽屉（`app/src-tauri/android/native/DrawerView.kt`、`SegmentBar.kt`），设计定稿＝`.huashu-design/app-design/archive/progress-tree/proto/02-inline.html`。
