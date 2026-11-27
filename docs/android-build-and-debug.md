# Android 打包与 MuMu 调试接线（本机实测记录）

> 记录时间：2026-11-14。环境已就绪，以下命令可直接复现。
> 工具链下载方法见 [android-toolchain-download.md](./android-toolchain-download.md)。
> 平台口径：本文的 MuMu 接线只适用于 Windows 实测机。macOS 用 Android Studio 模拟器（AVD），口径以 AGENTS.md §3 为准。

## 一、结论

| 项 | 值 |
|---|---|
| APK 产物 | `dist/dsh-pocket-android-arm64.apk`（6.89 MB） |
| 包名 / 版本 | `com.yekz.dshpocket` / versionName `0.3.54`（versionCode 3054） |
| SDK | minSdk 24、targetSdk 37、compileSdk 37（app 模块）；tauri-android 与 opener 插件模块 compileSdk 36 |
| ABI | 仅 `arm64-v8a`（MuMu 通过 arm64 转译运行，实测正常） |
| 签名 | v2 方案，CN=DSH Pocket，keystore `%USERPROFILE%\.dsh\pocket-app.keystore` |
| MuMu 设备 | `127.0.0.1:16384`（model V2245A / Android 15 / SDK 35） |

## 二、必须绕开的坑

### 1. tauri CLI 的符号链接（Windows 非管理员）

`tauri android build` 在最后一步把 `.so` symlink 到 `jniLibs/`，报：

```
Failed to create a symbolic link ... Creation symbolic link is not allowed for this system.
For Windows 10 or newer: You should use developer mode.
```

本机 `IsInRole(Administrator)=False`、无 `SeCreateSymbolicLinkPrivilege`、`AppModelUnlock` 注册表不可写 → **硬限制，无法开启开发者模式**。

绕法：手动完成 CLI 应做的两步，再用 gradle 并排除 `rustBuild*` 任务（否则 `BuildTask.kt` 会再次调起 CLI）。

```powershell
# ① 前端资源 + 运行时 tauri.conf.json（Java 侧 PluginManager 会读 assets/tauri.conf.json 的 plugins 字段）
Copy-Item -Path app/dist/* -Destination app/src-tauri/gen/android/app/src/main/assets -Recurse -Force
# ② Rust .so
Copy-Item app/src-tauri/target/aarch64-linux-android/release/libdsh_pocket_app_lib.so `
          -Destination app/src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/ -Force
# ③ gradle（禁用 rustBuild* 以免重新触发 CLI）
cd app/src-tauri/gen/android
.\gradlew.bat assembleUniversalRelease -x rustBuildUniversalRelease `
  -x rustBuildArm64Release -x rustBuildArmRelease -x rustBuildX86Release -x rustBuildX86_64Release
```

`BuildTask.kt` 里的任务名规则：`rustBuild<Arch><Profile>`（arm64→Arm64、aarch64→universal 走 Universal）。

### 2. 手装 SDK 包缺 package.xml

`compileSdk=37` 需要 `platforms;android-37.0`，模块需要 `platforms;android-36`，另需 `build-tools;36.0.0`。
`platforms;android-37.0` 在 `repository2-1.xml` 里查不到（她属于 repository2-3 新 schema），且 sdkmanager 经代理下载总是拿到 0 字节。

做法：腾讯云镜像直连（不经代理，4 秒下完）→ 解压 → **手写 package.xml**（缺它会报）：

```
Failed to find target with hash string 'android-37.0' in: E:\android-dev\sdk
```

```powershell
curl.exe --noproxy '*' -L --ssl-no-revoke -o bt36.zip   https://mirrors.cloud.tencent.com/AndroidSDK/build-tools_r36_windows.zip
curl.exe --noproxy '*' -L --ssl-no-revoke -o plat37.zip https://mirrors.cloud.tencent.com/AndroidSDK/platform-37.0_r02.zip
curl.exe --noproxy '*' -L --ssl-no-revoke -o plat36.zip https://mirrors.cloud.tencent.com/AndroidSDK/platform-36-ext19_r01.zip
# 解压后顶层目录分别是 android-16 / android-37.0 / android-36-ext19，重命名落位：
#   build-tools\36.0.0、platforms\android-37.0、platforms\android-36
```

package.xml 要点（模板取已由 sdkmanager 装好的 `platforms/android-34/package.xml`，只替换 `<localPackage>` 段）：

- platform：`<api-level>` 写 **`37.0`**（字符串，不是 37），`xsi:type="ns11:platformDetailsType"`，`<extension-level>22</extension-level>`
- build-tools：`xsi:type="ns5:genericDetailsType"`，`<revision><major>36</major><minor>0</minor><micro>0</micro></revision>`

校验：`sdkmanager --list_installed` 能列出这三个包即成功。

补充保险：`gen/android/gradle.properties` 加

```properties
android.builder.sdkDownload=false
```

（AGP 自带下载器走代理会拉到 0 字节并卡死，组件已齐全时禁止它联网。）

### 3. 换图标后安卓包还是旧图，或切深色不换图

`app/src-tauri/icons/` 是 `tauri icon` 的产物。安卓另吃 `gen/android/app/src/main/res/`，
而 `gen/` 整棵被 .gitignore，重新生成后定制全丢。换母版后必须重跑生成链。

图标母版有两套，几何相同、只换配色：

- `app/app-icon.svg` / `app/app-icon.png`：日间版，桌面与 iOS 取这套静态图。
- `app/app-icon-night.svg` / `app/app-icon-night.png`：夜间版，只供安卓切图。

`tools/make-icon.mjs` 同时产出 PNG 母版、自适应图标的 foreground 矢量图、
`values` / `values-night` 两套颜色，以及 `mipmap-*` / `mipmap-night-*` 两套旧式启动图标。
`tools/patch-android-gradle.mjs` 在 `npm run android` 的 `preandroid` 阶段把这一整套写进 `gen/`，
并覆盖 Tauri init 留下的 `drawable-v24` 机器人模板。

判据：

- `aapt dump badging <apk>` 里 `application:` 的 `icon=` 指向的 png 抽出来看，或直接看桌面图标。
- 系统切深色后启动器取夜间图。部分启动器会缓存图标，需重启桌面或重装才刷新。

做法（换图标后、打安卓包前，顺序不能反）：

```powershell
node tools/make-icon.mjs            # 重写 app-icon.png 与 app-icon-night.png
cd app; npx tauri icon app-icon.png  # 重写桌面 / iOS 静态图标，也会覆盖 gen 里的旧式图标
cd ..; node tools/make-icon.mjs --android  # 把日夜两套 Android 资源写回 gen
npm run android                     # preandroid 会再补一次，幂等
```

iOS 不随系统深浅色自动换图标，只带日间静态图。

### 4. debug 包会把 .so 换成未 strip 的调试版

debug 打包要求把 `target/aarch64-linux-android/debug/*.so` stage 进 `jniLibs/arm64-v8a/`，
它是**未 strip 的 153 MB**。gradle 只会打包 jniLibs 里现有的文件、不会自己换回 release 版，
所以紧接着打 release 会得到 ~155 MB 且带调试符号的包。

判据：`aapt dump badging` 一切正常但 APK 体积 > 50 MB；或 `unzip -l <apk>` 里 `lib/arm64-v8a/*.so` 是 153 MB。
做法：release 打包前重新 stage release .so（上面第 1 条的 ②），再 gradle。

### 5. release 签名跟机器绑定，换机器打的包装不上

`gen/android/app/build.gradle.kts` 的 `signingConfigs.release` 读 `POCKET_KEYSTORE`，
缺省 `$HOME/.dsh/pocket-app.keystore`（口令/alias 缺省 `pocketdev` / `pocket`）。
keystore 不进仓库，所以每台机器各有一把钥匙 —— 换一台机器打包，签名就变了，手机上覆盖安装会报：

```
应用未安装：软件包与现有软件包存在冲突。
安装包的开发者签名有异常，建议清除同包名的数据或联系开发者。
```

判据：`apksigner verify --print-certs <apk>` 的 SHA-256 与手机上已装那一版不一致。
做法：所有打包机器共用同一份 keystore 文件（拷到 `~/.dsh/pocket-app.keystore`，或设 `POCKET_KEYSTORE` 指过去）；
若基线已经分叉且拿不到旧钥匙，只能先卸载重装一次，把手机上的签名基线换成新钥匙（会清掉已配置的电脑连接）。

### 6. 权限没进安装包：脚本打印「已声明」但清单里什么都没有

现象：手机上网页能打开（公网隧道正常），App 里内网地址永远「不通」；通知一条也不弹。
Android 17（API 37）起 `targetSdk >= 37` 默认**禁止访问局域网**，必须声明
`android.permission.ACCESS_LOCAL_NETWORK` 并在运行时请求；通知则是 Android 13+ 的
`POST_NOTIFICATIONS`。两条都不声明时，系统连权限框都不会给，请求直接判拒。

判据：

```powershell
& "$env:ANDROID_HOME\build-tools\<版本>\aapt.exe" dump permissions dist\dsh-pocket-android-arm64.apk
```

只看到 `INTERNET`（外加自造的 `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`）就是没进包。

根因在 `tools/patch-android-gradle.mjs`：它按 `<uses-permission android:name="android.permission.CAMERA" />`
那行做 `replace` 插入权限，而 Tauri 生成的清单里**根本没有 CAMERA 行**，`replace` 找不到锚点
就静默什么都不做，脚本却照样打印「已声明」。现在锚点改成必有的 `INTERNET` 行，并且写完回读、
缺一条就抛错 —— 这个脚本最危险的失败模式是「打印成功但什么都没改」。

判据与插入逻辑在 `tools/manifest-permissions.mjs`（纯函数），`test/manifest-permissions.test.js`
用它对着「只有 INTERNET、没有 CAMERA」的模板锁住四条权限必须进包、重复跑不叠注释、模板不认识时必须
报出缺失而不是假装成功。

### 7. 裸 `cargo build --release` 打出来的包是 dev 模式，装上只有一行红字

现象：装好后一打开就是深色空白页，左上角一行
`Failed to request http://localhost:1420/: error sending request for url (http://localhost:1420/)`。

原因：`tauri android build` 调 cargo 时会带上它自己的环境（关掉 dev 开关），前端资源被编进
`.so`；直接 `cargo build --release --target aarch64-linux-android` 少了这套环境，编出来的是
**dev 模式**二进制 —— 它以为有个开发服务器在 1420，于是去请求它。

判据（不用装机就能看出来）：

```powershell
$t=[Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($so))
$t.Contains('assets/index-')   # True = 前端已内嵌（生产模式）；False = dev 模式，别打包
```

另外看体积：dev 模式那份 5,862,304 B，生产那份 5,541,776 B。
做法：用 `npx tauri android build --apk --target aarch64` 生成 `.so`（它在最后建符号链接那步会
失败，属正常），再把 `target/aarch64-linux-android/release/libdsh_pocket_app_lib.so` 拷进
`jniLibs/arm64-v8a/`，最后交给 gradle。

这道判据现在是自动的：`node tools/clean-build.mjs --collect` 收包前读 `jniLibs/arm64-v8a/` 那份
`.so`，dev 模式直接拒绝收包（判据与文案在 `tools/native-lib.mjs`，`test/native-lib.test.js` 锁着）。

### 8. 更新清单地址没配，包能装但「检查更新」永远说没配服务器

`app/src/update.js` 读 `import.meta.env.VITE_UPDATE_URL`；构建时没给这个变量也能出包、能启动，
只有用户真去点「检查更新」才发现，代价是一次发版。

`app/vite.config.mjs` 现在在 `command === 'build'` 时校验，缺了或不是 http(s) 地址就抛错终止构建。
判据与文案在 `app/build-env.mjs`（纯函数，`test/build-env.test.js` 锁着）。
本地要构建就先建 `app/.env`（gitignored，照 `app/.env.example` 抄一份），
内容形如 `VITE_UPDATE_URL=https://dsh-pocket.chonghuo.vip/update.json`。

## 三、每进程必设的环境变量

User 级环境变量不会被新起的 pwsh 继承，打包脚本里必须显式注入：

```powershell
$env:JAVA_HOME='E:\android-dev\jdk-17.0.21.0.2+1'
$env:ANDROID_HOME='E:\android-dev\sdk'
$env:NDK_HOME='E:\android-dev\sdk\ndk\27.0.12077973'
$env:JAVA_TOOL_OPTIONS='-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=7897 -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=7897'
Remove-Item Env:CARGO_HTTP_PROXY,Env:CARGO_HTTPS_PROXY -ErrorAction SilentlyContinue   # cargo 挂代理必炸 schannel 吊销检查
```

打包前清 `gen/android/.gradle/configuration-cache`（RELEASE.md 要求）。

## 四、adb 调试接线

已完成：

1. `E:\android-dev\sdk\platform-tools` 与 `E:\android-dev\bin` 追加进用户 PATH（顺带修好 PATH 里一处条目录粘连 `...CodeBuddy CN\binC:\Users\...`）。
2. `mumu.cmd` 快捷脚本（`E:\android-dev\bin\mumu.cmd`）：现在只是薄封装，转调仓库内的 `tools/mumu.mjs`。逻辑入库后能跟着 git 走，`mumu.cmd` 在仓库外只剩两行入口。跑 `mumu help` 看全部命令。

| 命令 | 作用 |
|---|---|
| `mumu diag [outDir]` | 一键诊断包。先广播让设备落盘 navstate / uistate，再拉诊断日志、崩溃记录、两份状态、版本信息，写进带时间戳的目录 |
| `mumu plog` | 一键打印 `pocket-log.txt` 与 `crash.txt`，省去手工敲多条 adb |
| `mumu hook <action>` | 封装五个调试广播：`navstate` / `open` / `uistate` / `crashtest` / `crashpage`。action 取值由 `tools/patch-android-gradle.mjs` 定义，守卫钉一致 |
| `mumu devices` | 列设备 |
| `mumu connect` | 连接 127.0.0.1:16384 并等就绪 |
| `mumu install [apk]` | 安装（默认 dist/dsh-pocket-android-arm64.apk） |
| `mumu run` / `mumu stop` | 启动 / 强停 |
| `mumu log [-s TAG]` | logcat **一次性 dump** 后退出 |
| `mumu tail` | 实时 logcat |
| `mumu shot [out.png]` | 截图到当前目录 |
| `mumu shell CMD` | 设备内执行命令 |
| `mumu uninstall` | 卸载 |

诊断包拼装逻辑、命令清单、广播 action 都在 `tools/mumu.mjs`。`test/mumu.test.js` 钉命令拼装，`test/guards/mumu-wiring.test.js` 钉 action 与设备常量在 patch 模板与 mumu 工具两端一致；gen 实体不在仓库，另一个守卫按生成物是否存在决定是否跳过逐字节比对。

3. 实测通过的调试动作：

```
adb devices -l                       # 4 个端点均 device
adb -s 127.0.0.1:16384 install -r dist/dsh-pocket-android-arm64.apk   # Success
adb -s 127.0.0.1:16384 shell am start -W -n com.yekz.dshpocket/.MainActivity
adb -s 127.0.0.1:16384 shell pidof com.yekz.dshpocket                  # 4521
adb -s 127.0.0.1:16384 reverse tcp:18080 tcp:18080                     # 端口反转到本机
adb -s 127.0.0.1:16384 exec-out screencap -p > shot.png
```

## 五、debug 包（可调 WebView / 可 attach）

产物 `dist/dsh-pocket-android-arm64-debug.apk`，`application-debuggable`，签名 = Android Debug 证书
（`f05083f3…`，与 release 的 `7faf41dd…` 不同 → **装 debug 必须先卸载 release**，会清掉已配置的电脑连接）。

一键脚本：`pwsh -NoProfile -File E:\android-dev\gradle-build-debug.ps1`

```
# ① tauri CLI 编 debug .so（最后仍在 symlink 处失败，属预期，忽略退出码）
tauri android build --apk --debug --target aarch64
# ② 手动 stage：前端 dist → assets；debug .so → jniLibs/arm64-v8a
#    并把 assets/tauri.conf.json 的 devUrl 去掉（debug 包走内嵌资源，不连 dev server）
# ③ gradle
gradlew assembleUniversalDebug -x rustBuildUniversalDebug -x rustBuildArm64Debug \
        -x rustBuildArmDebug -x rustBuildX86Debug -x rustBuildX86_64Debug
```

### 调试通道（已实测通）

```
mumu install-debug      # 卸载 release + 装 debug
mumu run
mumu devtools           # 转发 9222 并打印端点
```

- `chrome://inspect` → Devices 里出现 `com.yekz.dshpocket`，点 inspect 直接调页面（页面 URL `http://tauri.localhost/`）。
- `http://localhost:9222/json` 可拿到 `webSocketDebuggerUrl`，接 CDP 用。
- 设备侧套接字：`@webview_devtools_remote_<pid>`（pid 变了要重跑 `mumu devtools`）。
- `mumu crash` 看 crash buffer；`mumu log -s TAG` 抓指定标签。

### CDP 脚本三条坑（都是实测踩过的）

- **别先发 `Runtime.enable` / `Log.enable`**：DSH 页面挂上调试器后事件量很大，逐条消费会把超时耗光，表现成「求值没有回包、像是页面断开」。直接发一条 `Runtime.evaluate`、只等 `id` 匹配的回包最省事（`E:\android-dev\cdp.ps1` 就是这么写的）。
- **`adb install -r` 之后 pid 会变**：套接字是 `webview_devtools_remote_<新 pid>`，`adb forward tcp:9222 ...` 必须重做，否则连上的是上一个进程的残端。
- **页面主线程会被占住几十秒**：开/关右栏面板会触发工作区扫描，这期间 `Runtime.evaluate` 一样是「没有回包」，等 20~30 s 再试就恢复——不是脚本坏了。
- **想回竖屏**：debug 包可 `run-as` 改 `shared_prefs/dsh_pocket.xml` 里 `landscape` 为 `false` 再重启；`settings put system user_rotation 0` 压不住 App 自己 `requestedOrientation` 的横屏请求。

包体 153 MB（debug .so 未 strip，146 MB 是调试符号）。想让安装快些可先 strip 再打包：
`E:\android-dev\sdk\ndk\27.0.12077973\toolchains\llvm\prebuilt\windows-x86_64\bin\llvm-strip.exe`

## 六、模拟器全局代理导致 `ERR_PROXY_CONNECTION_FAILED`

现象：App 里打开内网地址（如 `http://192.168.1.37:3081/`）报
`net::ERR_PROXY_CONNECTION_FAILED`，但 `ping` 目标主机是通的。

原因：MuMu 里设过**系统全局代理 `127.0.0.1:8888`**。这个 `127.0.0.1` 指的是模拟器自己，
里面没有任何代理进程在监听，于是 WebView 的每个请求都被送去一个死端口。

```
mumu proxy          # 看当前代理
mumu proxy off      # 清除（settings put global http_proxy :0 + 删三项）
mumu restart        # 必须重启 App，WebView 每进程读一次代理配置
```

实测：清掉后内网地址 8 ms 直连成功，DSH 首页正常加载（`devtools` 里 url = `http://192.168.1.37:3081/`）。

排查要点：`adb shell settings get global http_proxy`、`ping` 目标、以及 `toybox nc HOST PORT` 直连探测
（模拟器里没有 curl）。代理是设备级设置，清掉后不会自己回来；若清理后重启模拟器又出现，
去 MuMu 设置 / 装了代理类 App 的地方关掉。

## 七、已知限制

- release 包不可调试（无 `DEBUGGABLE`、无 `webview_devtools` 套接字），要调试用上面第五节。
- APK 只含 `arm64-v8a`，x86_64 真机（不含 arm 转译）不可用；如需可在 `app/package.json` 的 android 脚本里补 `--target x86_64` 或打 universal。
- `mumu log` 默认 dump 后退出，实时看日志用 `mumu tail`（两者都会阻塞，脚本调用时注意加超时）。

## 八、模拟器里「点会话点不开」：WebView 太老，缺 Promise.withResolvers

现象：DSH 页面能打开、会话列表也显示，但点任意一条会话毫无反应（不报错、不跳转）。

定位手段（debug 包 + chrome://inspect 的 CDP，见第五节）：

```
adb shell dumpsys webviewupdate | head -n 5
#   Current WebView package (name, version): (com.android.webview, 110.0.5481.154.1)
```

点了会话之后，页面控制台抛出：

```
Uncaught TypeError: Promise.withResolvers is not a function
    at new ClientSessionReference        (dsh 客户端 bundle)
    at ClientSessions.retainScope
    at ClientSessions.retain
    at UiWorkspaceService.replaceMain
    at UiWorkspaceService.openSession
    at onClick                          (侧栏 session-row 的点击处理器)
```

根因：MuMu 内置的 Android System WebView 是 **Chromium 110**，
而 `Promise.withResolvers` 要到 **Chromium 119** 才有。
DSH 前端在「打开会话」的路径上用了它，旧 WebView 里就是 undefined → 点击处理器一进就抛，路由不动。

修法（已落在 App 侧，不改 DSH 前端）：`app/src-tauri/src/webview-polyfill.js`
按「缺了才补」补齐一批 ES2024 内建（`Promise.withResolvers` / `Promise.try` /
`Object.groupBy` / `Map.groupBy` / `Set` 集合运算 / `Array.fromAsync` /
`String.prototype.isWellFormed|toWellFormed` / `URL.canParse` / `RegExp.escape`），
由 `lib.rs` 的 `POLYFILL_JS` 常量注入：

- 桌面端子 webview：`WebviewBuilder::initialization_script`（document start）
- 移动端主 webview：`on_page_load` 里 `webview.eval(POLYFILL_JS)`，早于底栏脚本注入

验证：注入后点会话，页面 title 变成会话标题、URL 不变（SPA 内切换），控制台无 TypeError。

顺带记下这台设备缺的清单（Chromium 110 实测）：
缺 `Promise.withResolvers`、`Promise.try`、`Object.groupBy`、`Map.groupBy`、`Set.union/intersection/difference/symmetricDifference/isSubsetOf/isSupersetOf/isDisjointFrom`、`Array.fromAsync`、`String.prototype.isWellFormed/toWellFormed`、`URL.canParse`、`RegExp.escape`、迭代器助手；
已有 `Promise.any/allSettled`、`Array.prototype.at/findLast/toSorted/with`、`Object.hasOwn`、`structuredClone`、`AbortSignal.any/timeout`、`crypto.randomUUID`、`CSS :has()/dvh/container`。