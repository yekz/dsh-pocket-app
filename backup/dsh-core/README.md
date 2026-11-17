# DSH 核心包改动备份（backup/dsh-core）

本目录保存「DSH 左侧会话列表行内进度条与子代理树」本次改动所碰过的原始文件、补丁源码与重打包工具。
改动目标是安装目录里的 `D:\dsh\resources\app.asar`（Electron 归档，只读、原生工具读不了、asar 内路径不能用 Copy-Item）。

## 一、目录

| 路径 | 内容 |
| --- | --- |
| `original/app.asar.original` | 改动前的整包原版 asar，209021953 B，SHA256 `14CFD81C9135BF0AFB89417543C94F9ECFE09266574452A9B106890C698725AE` |
| `original/src/workspace.client.js.original` | 目标文件改动前原文，205018 B，`@deepseek-ai/dsh-client-ui-workspace/lib/client.js` |
| `original/src/Rows.tsx.original` | 同包 TSX 源码（只读参考，运行时不用） |
| `original/src/Rows.module.css.original` | 同包样式（只读参考，运行时不用） |
| `original/src/tree.ts.original` | 同包投影类型与 SessionNode 定义（只读参考） |
| `work/client.js.current` | 从 asar 提取的目标文件（与 original 同内容，补丁输入） |
| `work/client.js.patched` | 打完补丁的目标文件，215671 B，SHA256 `c43db29dd113083b1df7012cd1c9b0a67a684eb3e666fd08dad3acbc5b1ca8a1` |
| `work/app.asar.patched` | 打完补丁并重打包的 asar，209032622 B，SHA256 `9F258CB10FF7261C203A37A0EE4554FC8CE478B5F884346D42BDBF3E983DD652`（当前已装进安装目录的就是这一份） |
| `repack/asar.mjs` | 自建 asar 读写工具（info / extract / pack / verify） |
| `repack/patch.mjs` | 补丁脚本：client.js.current → client.js.patched |
| `repack/sidebar-progress.js` | 补丁的唯一实现（纯逻辑，被 patch.mjs 内联进产物） |
| `work/probe.*.txt`、`work/*.client.js` | 调研期取样（数据形状、CSS、加载器），仅供追溯 |

`.gitignore` 忽略 `original/app.asar.original` 与 `work/app.asar.patched`：单文件 209 MB，超过 Gitee 与常见 Git 托管的单文件上限。
两个大包留在本机磁盘即可，可回退性由「原版 client.js + 补丁脚本」保证——按下面第三节能从原版 client.js 重新生成完全相同的整包。

## 二、回退（30 秒）

```powershell
Copy-Item 'E:\projects\dsh-pocket\backup\dsh-core\original\app.asar.original' 'D:\dsh\resources\app.asar' -Force
```

然后重载界面（Ctrl+R 或重启 DSH）。校验原版 SHA256 应为 `14CFD81C…725AE`。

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
- 新增第二行：`等你回答` 红三角（有则显示）、`任务 完成/总数`、`子代理 在跑/总数`、当前模型简化名。
- 分格进度条：一格一件事，完成格 `#29C258`、进行中格主题色、剩余轨道色；超过 14 格退化为连续条。
- 子代理树：只列在跑的，全部显示不折叠，每行带各自已进行时长与缩进折线；点节点打开子会话，点行其余位置仍打开父会话。

口径与样式来源＝安卓原生抽屉（`app/src-tauri/android/native/DrawerView.kt`、`SegmentBar.kt`），设计定稿＝`.huashu-design/proto/02-inline.html`。
