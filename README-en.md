<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle" style="vertical-align: middle; margin-right: 12px;">DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · English · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> A native rebuild of the full DSH session flow, with every tool card redrawn. Progress for every running session and the current one, all at a glance.

## Contents

- [Design principles](#design-principles) · [Screenshots](#screenshots) · [Download](#download) · [First run](#first-run)
- [Related repositories](#related-repositories) · [Development](#development) · [Security](#security) · [Getting help](#getting-help)

## Design principles

### Bring the whole DSH flow into native code, not a wrapper

We rebuilt the complete DSH session flow. Every tool card is drawn as a native View: file reads and writes, search, shell commands, questions, task trees, MCP calls, diff highlights, code highlights, ANSI output, and image cards. From the first streamed token to the last tool result, everything renders natively. The phone runs a native shell: the session flow and tool cards are drawn by Kotlin Views, with no WebView.

### Progress you can read at a glance

Every running session shows its overall progress in the overview and drawer. Inside the current session, task lists, subagent trees, goals, and team tasks appear side by side, with the summary bar and bottom overlay each showing a different level of detail. You do not need to tap through or wait for a refresh. Progress comes to you.

### More highlights

- **Split screen and session overview.** On desktop, each machine gets a native child window you can drag and resize. One click lays out every running session as an automatic grid.
- **Multi-machine address book.** Each machine keeps up to three lines: LAN, relay, and Tailcat, each with its own password and latency. LAN comes first, and the client switches back automatically when you get home.
- **Native Android shell.** The top bar, drawer, settings, and chat page are Kotlin Views. Five notification types have separate switches and channels, including on the lock screen.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## Screenshots

### Phone

<table>
<tr>
<td><img src="docs/assets/screenshots/mobile-task-tree.webp" alt="Task tree" width="180"><br>Task tree and goal progress</td>
<td><img src="docs/assets/screenshots/mobile-code-diff.jpg" alt="Code diff" width="180"><br>Code diff highlight</td>
<td><img src="docs/assets/screenshots/mobile-credits-status.jpg" alt="Credits and quota" width="180"><br>OpenCode quota and credits</td>
<td><img src="docs/assets/screenshots/mobile-web-mode.jpg" alt="Web mode session flow" width="180"><br>Web mode</td>
</tr>
<tr>
<td><img src="docs/assets/screenshots/mobile-diff.webp" alt="Diff" width="180"><br>File diff and deliverables</td>
<td><img src="docs/assets/screenshots/mobile-web-design.jpg" alt="Web mode multi-machine design board" width="180"><br>Web mode design board</td>
<td><img src="docs/assets/screenshots/mobile-web-diff.jpg" alt="Web mode git diff" width="180"><br>Web mode diff</td>
<td><img src="docs/assets/screenshots/mobile-workspaces.webp" alt="Workspace drawer" width="180"><br>Workspace drawer and machine switch</td>
</tr>
</table>

### Desktop

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## Download

Desktop packages are built on the machine that produces them. Get the package for your platform from its own release.

| Platform | Version | Package |
| --- | --- | --- |
| Android (arm64) | 4.0.7 | [dsh-pocket-android-arm64.apk](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-android-arm64.apk) |
| macOS (Apple Silicon) | 4.0.7 | [dsh-pocket-macos-arm64.dmg](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-macos-arm64.dmg) |
| Windows (x64) | 4.0.7 | [dsh-pocket-windows-x64-setup.exe](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-windows-x64-setup.exe) |

All releases are on [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases). Updates are verified by the Tauri updater.

## First run

1. On your computer, open Phone access in DSH settings. The page shows the LAN address and a QR code.
2. Connect the phone to the same WiFi. Tap Add computer in the app and scan the code.
3. The line and password are saved together. The machine appears in the address book. The client falls back to Tailcat or relay when LAN is unreachable.

## Three honest answers

**The web page works. Why build an app?** It works, but each public-network visit costs a full page load. Switching machines means another full navigation, and the address book, sessions, and lines all reload. The native shell replaces the session page, drawer, and settings with native Views. Switching machines now only changes the relay target and reloads data.

**Why is there no iOS build?** The author uses Android. The build script is still there (`npm run ios`) but never entered the release flow. PRs are welcome if you can test it on a real device.

**Why not one codebase for every platform?** We tried that first. The shell and the page shared one WebView main thread and slowed each other down. Android moved to native Kotlin. Desktop kept the web shell. Both sides call the same Rust business functions.

## Related repositories

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## Development

You need Node 22 or newer and the Rust toolchain. Android also needs JDK 17, Android SDK, and NDK. The engineering contract is in [AGENTS.md](AGENTS.md).

```sh
cd app
npm install
npm run dev            # frontend only (vite)
npm run desktop        # desktop app in dev mode (tauri dev)
npm run mac            # macOS .app (build on a Mac only)
npm run win            # Windows NSIS (build on Windows only)
npm run android        # Android APK (aarch64)
```

Verify and release:

```sh
cd app && npm run build
cd app/src-tauri && cargo test --lib
```

> Write the three `export` lines separately. On one line, `$ANDROID_HOME` expands before assignment, `NDK_HOME` becomes `/ndk/...`, and Tauri reports an invalid Android NDK. macOS and Android builds cannot run in parallel. See the [release flow](docs/部署/发版流程.md).

## Contributing

Check existing issues first. Open a new issue describing what you plan to change. Before editing, pass the three gates in [AGENTS.md](AGENTS.md) §7. After editing, run `npm run build` and `cargo test --lib`. For native view changes, walk the main path in an emulator as required by rule 21.

## Security

- Addresses and passwords live in `servers.json` in the app config directory with mode `0600` (current user only).
- Probes only check line reachability. They do not validate passwords: a wrong password shows the login page instead of a false offline switch.
- The password goes into `?token=` on connect, and the server turns it into a cookie. Leave the password empty in the address book and type it in the page if you prefer.
- Clearing the cache only removes local copies on the phone. It never touches files or sessions on the computer.

Security audits are in [docs/安全/](docs/安全/).

## Getting help

Open an issue on [GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues). Include reproduction steps, phone model, and Android version. For native shell issues, add this log:

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## License

[GPL-2.0](LICENSE).
