# Android 工具链下载方法与镜像实测记录

> 首次给 `E:\projects\dsh-pocket`（Tauri 2 项目）打 Android APK 时，本机没有任何 Android 打包环境，
> 需要从零下载 JDK 17 / Android cmdline-tools / NDK r27c。本文记录**实测过的源、速度、参数、踩坑**，
> 以后重装或换机直接照做，不用再试错。
> 记录时间：2026-11-13，环境 = Windows + Clash Verge（TUN 模式）。

## 一、本机网络环境（决定一切的前提）

| 项 | 实测值 |
|---|---|
| 代理软件 | Clash Verge，本地混合端口 `127.0.0.1:7897` |
| WinINET 设置 | `ProxyServer=127.0.0.1:7897`，但 **`ProxyEnable=0`** → curl / winget 默认**不读**这个代理 |
| 环境变量 | 只有 `NO_PROXY`；**没有** `HTTP_PROXY` / `HTTPS_PROXY` |
| DNS | `dl.google.com` 等解析到 `198.18.1.x`（Clash TUN 的 fake-ip 段） |
| 下载工具 | `C:\WINDOWS\system32\curl.exe`（系统自带）、`C:\WINDOWS\system32\tar.exe`（解压/校验 zip） |

结论：**必须给 curl 显式 `-x` 指定代理**，否则直连 fake-ip 又慢又不稳。

## 二、测速对比（下载前 2MB range 实测）

第一轮（早期）：

| 通道 | 速度 |
|---|---|
| `--noproxy '*'` 直连 | 181 KB/s |
| `socks5h://127.0.0.1:7897` | 964 KB/s |
| `http://127.0.0.1:7897` | 678 KB/s |

第二轮（更精确，分文件）：

| 通道 | cmdline-tools | NDK |
|---|---|---|
| `socks5h://127.0.0.1:7897` | 781 KB/s | 925 KB/s |
| **`http://127.0.0.1:7897`** | **983 KB/s** | **1146 KB/s** |

**最终结论：`http://127.0.0.1:7897`（普通 HTTP 代理）最快也最稳**，优于 socks5h。大文件一律走它。

## 三、源可达性（Invoke-WebRequest HEAD，均 200 除非注明）

| 用途 | URL | 结果 |
|---|---|---|
| JDK 17（Adoptium） | `https://api.adoptium.net/v3/binary/latest/17/ga/windows/x64/jdk/hotspot/normal/eclipse` | 200，但会 **302 跳 GitHub**，配合 `-C -` 容易挂起 |
| **JDK 17（微软，最终采用）** | `https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip` | 200，**不跳 GitHub**，最稳 |
| cmdline-tools | `https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip` | 200，`Content-Length: 153583359`，`Accept-Ranges: bytes` |
| NDK r27c | `https://dl.google.com/android/repository/android-ndk-r27c-windows.zip` | 200，`Content-Length: 781511249`，`Accept-Ranges: bytes` |
| Gradle | `https://services.gradle.org/distributions/gradle-8.9-bin.zip` | 200 |
| Rust 镜像 | `https://rsproxy.cn`、`https://mirrors.tuna.tsinghua.edu.cn/rustup` | 200 |
| ❌ 清华 TUNA Adoptium / AndroidSDK 具体路径 | `mirrors.tuna.tsinghua.edu.cn/Adoptium/...`、`.../AndroidSDK/...` | **全部 404，不可用** |
| ❌ static.rust-lang.org 直连 | — | SSL 失败 |
| ❌ winget 源 | `winget install Microsoft.OpenJDK.17` | 源更新失败 `WinHttpSendRequest: 12029`，装不了 |

> NDK 版本号对照：**r27c = 27.0.12077973**，正好等于 README 里 `NDK_HOME=$ANDROID_HOME/ndk/27.0.12077973`。
> 所以把下载的 `android-ndk-r27c/` 目录直接改名放到 `sdk/ndk/27.0.12077973/` 即可对齐，
> **不必**再用 sdkmanager 下载一遍 NDK。

## 四、必备 curl 参数（缺一不可）

```powershell
curl.exe -L --ssl-no-revoke `
  -x http://127.0.0.1:7897 `
  --fail --silent --show-error `
  --retry 3 --retry-delay 3 `
  --speed-time 40 --speed-limit 2048 `
  -C - -o <输出文件> <URL>
```

| 参数 | 为什么 |
|---|---|
| `--ssl-no-revoke` | **不加必报错**：`curl: (35) schannel: next InitializeSecurityContext failed: CRYPT_E_REVOCATION_OFFLINE (0x80092013)` |
| `-x http://127.0.0.1:7897` | 显式走代理，读 fake-ip 才快 |
| `-L` | 跟随重定向 |
| `-C -` | **断点续传**，大文件（NDK 745MB）必开，断了接着下而不是重来 |
| `--speed-time 40 --speed-limit 2048` | 低于 2KB/s 持续 40s 判定卡死，自动断开让外层循环重试 |
| `--retry` | 配合续传自愈 |

**完整性校验（每个 zip 下完必做）**：
```powershell
& tar.exe -tf <file.zip> > $null 2>&1
# $LASTEXITCODE -eq 0 才是完整 zip；-eq 1 = 残件，必须续传/重下
```

## 五、踩过的坑（血泪，别再犯）

1. **绝不并发启动多个下载任务写同一批文件**：两个后台 pwsh 同时 `-o jdk17.zip`，互相覆盖 → 0 字节/残件。
2. **绝不中途 `Get-Process curl \| Stop-Process -Force`**：这会把自己正在下载的 curl 一起杀掉，产生残件。要停就停「后台任务」，且确认只影响目标任务。
3. **`-C -` + `socks5h` + Adoptium(跳 GitHub) 组合会挂起**：JDK 卡在 0 字节 148 秒不动。换 `http` 代理 + `aka.ms` 微软直链解决。
4. **`--noproxy '*'` 直连 aka.ms 不稳**：会把已下的文件 truncate 回 0 字节。改走 http 代理后一次性下全。
5. **winget 装 JDK 走不通**（源 12029），别浪费时间。
6. 大文件下完**一定要 `tar -tf` 校验**，`curl exit=0` 也可能只写到一半（代理提前断流时）。

## 六、最终成功配方（3 个包全部下载完整）

统一用「外层循环 + 单次 curl 续传 + tar 校验」直到 `complete=True`：

```powershell
$px = 'http://127.0.0.1:7897'
$ok = $false
for ($i=1; $i -le 12 -and -not $ok; $i++) {
  & curl.exe -L --ssl-no-revoke -x $px --fail --silent --show-error `
      --retry 3 --retry-delay 3 --speed-time 40 --speed-limit 2048 `
      -C - -o <file> <url>
  & tar.exe -tf <file> > $null 2>&1
  $ok = ($LASTEXITCODE -eq 0)
}
```

实测结果（均 `tarExit=0 complete=True`）：

| 文件 | 来源 | 字节数 | zip 顶层目录 |
|---|---|---|---|
| `msjdk17.zip` | `https://aka.ms/download-jdk/microsoft-jdk-17-windows-x64.zip` | 187,236,595 | `jdk-17.0.21.0.2+1/` |
| `cmdline-tools.zip` | `https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip` | 153,583,359 | `cmdline-tools/` |
| `ndk-r27c.zip` | `https://dl.google.com/android/repository/android-ndk-r27c-windows.zip` | 781,511,249 | `android-ndk-r27c/` |

JDK 用微软包实测 `javac 17.0.21.0.2` / `openjdk version "17.0.21.0.2" 2026-10-22 LTS`。

## 七、解压与落位（下载之后的复用步骤）

```powershell
$sdk = 'E:\android-dev\sdk'
# 1) JDK：解压到 E:\android-dev\，得到 E:\android-dev\jdk-17.0.21.0.2+1\
& tar.exe -xf 'E:\android-dev\downloads\msjdk17.zip' -C 'E:\android-dev'

# 2) cmdline-tools：解压后把内层 cmdline-tools\ 改名为 latest\
#    目标结构：$sdk\cmdline-tools\latest\bin\sdkmanager.bat
& tar.exe -xf 'E:\android-dev\downloads\cmdline-tools.zip' -C "$sdk\cmdline-tools"
Rename-Item "$sdk\cmdline-tools\cmdline-tools" 'latest' -Force

# 3) NDK：解压后把 android-ndk-r27c\ 放到 $sdk\ndk\27.0.12077973\
& tar.exe -xf 'E:\android-dev\downloads\ndk-r27c.zip' -C "$sdk\ndk"
Rename-Item "$sdk\ndk\android-ndk-r27c" '27.0.12077973' -Force
```

## 八、环境变量（打包前设置）

```powershell
[Environment]::SetEnvironmentVariable('JAVA_HOME', 'E:\android-dev\jdk-17.0.21.0.2+1', 'User')
[Environment]::SetEnvironmentVariable('ANDROID_HOME', 'E:\android-dev\sdk', 'User')
[Environment]::SetEnvironmentVariable('NDK_HOME', 'E:\android-dev\sdk\ndk\27.0.12077973', 'User')
$env:JAVA_HOME='E:\android-dev\jdk-17.0.21.0.2+1'; $env:ANDROID_HOME='E:\android-dev\sdk'; $env:NDK_HOME='E:\android-dev\sdk\ndk\27.0.12077973'
$env:PATH = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\cmdline-tools\latest\bin;$env:ANDROID_HOME\platform-tools;C:\Users\Administrator\.cargo\bin;$env:PATH"
```

sdkmanager 装 SDK 平台 / build-tools（同样走 http 代理，需带 `JAVA_TOOL_OPTIONS` 或 `HTTPS_PROXY`）：
```powershell
$env:JAVA_TOOL_OPTIONS = '-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=7897 -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=7897'
& "$env:ANDROID_HOME\cmdline-tools\latest\bin\sdkmanager.bat" --licenses   # 全部 y 接受
& "$env:ANDROID_HOME\cmdline-tools\latest\bin\sdkmanager.bat" "platforms;android-34" "build-tools;34.0.0" "platform-tools"
```

Rust 安卓 target（用 rsproxy 镜像，否则 static.rust-lang.org 直连 SSL 失败）：
```powershell
$env:RUSTUP_DIST_SERVER='https://rsproxy.cn'
$env:RUSTUP_UPDATE_ROOT='https://rsproxy.cn/rustup'
& 'C:\Users\Administrator\.cargo\bin\rustup.exe' target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

## 九、cargo 依赖镜像（打包时 downloading crates 卡住的修复）

`npm run android` 会触发 `cargo` 拉 crates。首次实测：

- 直连 `index.crates.io` → `curl: (35) schannel: failed to receive handshake, SSL/TLS connection failed`（5024ms 超时）。
- 走 `CARGO_HTTP_PROXY=http://127.0.0.1:7897` 代理拉 rsproxy → `SSL connect error (schannel: CRYPT_E_REVOCATION_OFFLINE 0x80092013)`，重试耗尽，**卡住不前进**。
- **`--noproxy '*'` 直连国内镜像均 200 秒回**：`https://mirrors.ustc.edu.cn/crates.io-index/config.json` 0.12s、`https://rsproxy.cn/index/config.json` 0.12s。

结论：**cargo 不要挂代理，直接走国内镜像**。写 `C:\Users\Administrator\.cargo\config.toml`：

```toml
[source.crates-io]
replace-with = "ustc-sparse"

[source.ustc-sparse]
registry = "sparse+https://mirrors.ustc.edu.cn/crates.io-index/"

[registries.ustc]
protocol = "sparse"

[net]
git-fetch-with-cli = true

[http]
check-revoke = false
multiplexing = false
```

并确保打包进程里**没有** `CARGO_HTTP_PROXY` / `CARGO_HTTPS_PROXY`（设了就会触发 schannel 吊销检查失败）。
`[http] check-revoke = false` 对应 curl 的 `--ssl-no-revoke`，关闭 schannel 吊销服务器检查。
设置后 `Updating ustc-sparse index` 立即通过，进入 `Compiling ...` 阶段。
