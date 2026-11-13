# 发版标准流程

按顺序做，不要跳步。App 壳和 dsh 插件是**两个独立产物**，只发其一用户看不到完整功能。

## 默认动作（用户已授权，不用问）

**每次改完代码，默认把这四件事按顺序做完，不要再问「要不要」：**

1. 重装 dsh 插件（第 2 步；`lib/**` 没改也照装，保持与仓库一致）
2. 打包新版 APK + dmg，版本号先 +1（第 1、3 步的构建部分）
3. 推发布到公网服务器：`node tools/publish-update.mjs --notes "..."`，并核验 `update.json` 与下载件的 size/sha256（第 1 步的发布部分）
4. 推代码到 `yekz`（第 4 步）

全部自动化，不需要用户确认。改 `lib/**` 时同样按这四件事走；下文「先分清改动在哪一侧」说的是**因果**上谁需要重打，不是流程豁免。

发布是「影响所有在用设备」的动作，所以它前面的构建与测试必须先绿：`npm test`、`cargo test --lib`、`cargo check`（含 android 目标）任一失败就停在这一步，不要带着红灯发布。

## 1. 打包安卓 app，推发布到服务器

先同步三处版本号（Cargo.lock 由构建自动更新）：

- `app/package.json`
- `app/src-tauri/tauri.conf.json`
- `app/src-tauri/Cargo.toml`

```sh
cd /Users/kezhong/projects/dsh-pocket
node client/build.mjs            # client/ 有改动时
npm test                         # 当前 19+ 用例（test/notify.test.js 等）
cd app
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
rm -rf src-tauri/gen/android/.gradle/configuration-cache
npm run android
```

推到服务器（脚本会一并上传已有的 macOS dmg；若本轮 mac 产物还没重建，它就是上一版的 dmg，第 3 步会重传）：

```sh
node tools/publish-update.mjs --notes "这次改了什么"
```

`update.json` 的契约是**按平台给包**：

```json
{
  "version": "0.3.52",
  "files": { "android": { "url": "...", "size": 0, "sha256": "..." },
             "macos":   { "url": "...", "size": 0, "sha256": "..." } },
  "notes": "...",
  "publishedAt": "..."
}
```

顶层**不要**放 `url/size/sha256`：那是最早那版只有单文件清单时的遗留字段，且永远只指向 Android APK。桌面端老 App 在 `files` 里找不到 `macos` 时会退回顶层，拿 APK 的版本号弹「电脑端有安卓更新」。

发布后验证：

```sh
curl -sS https://dsh-pocket.chonghuo.vip/update.json
# 并全量下载 APK / dmg，核对 sha256 与 size 与 dist/update.json 一致
```

## 2. dsh 安装新版插件

**最容易漏的一步。** 用户设置页里的功能（如「任务通知」开关）来自插件，不来自 App 壳。只发第 1、3 步，用户装的仍是旧插件，界面上根本没有新功能。

按正式流程安装新版 dsh-pocket 插件到对应 profile（例如 desktop），让它指向含新代码的版本，然后重启 dsh / 桌面版。

临时联调或本机验证可用软链代替安装（见 `LOCAL-DEV.md`）：把 `~/.dsh/profiles/<profile>/node_modules/dsh-pocket` 换成指向仓库目录的软链。这只是开发手段，不是发版流程的替代。

## 3. 打包当前机器平台的桌面 app，并安装重启

```sh
cd app
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
npm run mac && npm run mac:dmg      # 本机 macOS arm64
```

产物在 `dist/`：`DSH Pocket.app/`、`dsh-pocket-macos-arm64.dmg`。安装到本机并重启桌面 App 生效。

若第 3 步的 dmg 与第 1 步上传的不是同一份，重跑一次 `node tools/publish-update.mjs --notes "..."` 把新 dmg 和清单一起推上去。

## 4. 打包无误后，再推送代码

**第 1～3 步（打包 → 发布 → 安装验证）全部确认无误之后，才推送这一轮的提交。** 别在打包前推：同步版本号、生成 `update.json` / APK / dmg 都要改代码，提前推容易把一个还没验证能跑的版本推成「已发布」。

**`dist/` 是构建产物，永远不进仓库**（已被 `.gitignore` 排除）。APK / dmg / `.app` / `update.json` 只由第 1 步的 `publish-update.mjs` 推到分发站，不提交、不推送。所以这里提交的只是源码改动：

```sh
git add -A
git status --short          # 确认没有 dist/ 或二进制产物
git commit -m "chore(app): 发布 0.3.xx"
git push yekz main        # 只推 yekz
```

本机到 github.com 偶发 `SSL_ERROR_SYSCALL`，推送失败等网络恢复后重试补推。

---

## 配套约束

- **只提交代码**：`dist/`、`.app`、`*.apk`、`*.dmg`、缓存/中间产物一律不入库；`client/client.js` 是 `package.json` 的 `./client` 导出、npm 包必须带的产物，属例外，要随源码提交（改 `client/index.jsx` 后跑 `node client/build.mjs` 重新生成并提交）。`package-lock.json` / `app/src-tauri/Cargo.lock` 是锁文件，保留。
- **代码推送是最后一步**：打包无误后才推（见第 4 步）。仓库只有 `yekz` 一个远端（`git@github.com:yekz/dsh-pocket.git`），旧的 `origin` 镜像已删除——它停在清理产物前的旧历史，再 fetch 会把几百 MB 的 dist 产物带回来。
- **先分清改动在哪一侧**，不然会白打一轮包：
  - `lib/**`、`client/**` → 属于 **dsh 插件**，走第 2 步（装插件 + 重启），App 不用重打。通知的判定、注入脚本、设置页界面全在这一侧，改完只需重启 dsh。
  - `app/**`、`tools/patch-android-gradle.mjs` → 属于 **App 壳**，走第 1、3 步（重打 APK / dmg）。
  - 例：让 App 一打开就请求通知权限，改的是 `lib/notify.mjs` 里的注入脚本 → 只要插件更新，不需要 0.3.53。
- **mac 与 android 打包不能并行**：`tools/clean-build.mjs` 会删 `app/src-tauri/gen/android/app/build`，并行会让 Gradle 报 `Input file does not exist ... app-metadata.properties`。必须串行，且 android 前先删 `gen/android/.gradle/configuration-cache`。
- 发布脚本配置在 `tools/publish-update.json`（sshTarget `www@8.137.20.100`、key `~/chonghuo.pem`、remoteDir `/www/wwwroot/dsh-pocket/public`、publicBase `https://dsh-pocket.chonghuo.vip`），此文件被 .gitignore 排除。
