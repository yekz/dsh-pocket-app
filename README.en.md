<p align="center">
  <img src="docs/assets/banner.jpg" alt="DSH Pocket" width="100%">
</p>

<h1 align="center">DSH Pocket</h1>

<p align="center">English | <a href="README.md">中文</a></p>

<p align="center"><sub>GPL-2.0 · Node ≥ 22 · version in <code>package.json</code></sub></p>

> **DeepSeek Harness in your pocket.** One DSH host plugin, one settings page. Scan a QR code and your phone shows the very same UI that is running on your computer — live, and fully interactive.

## What it is

**You are away from the keyboard, but you still want your DeepSeek Harness.**

A task is running on your computer and you want to see how far it got. You want the agent to look something up, and there is no remote desktop and no SSH at hand. The computer sits in a dorm or an office and you want to send a task, watch the output, tap an approval.

DSH Pocket does one thing: it proxies the local `dsh web` out to your phone, safely. What you open on the phone is the same UI, in sync, both directions. Install the plugin, restart `dsh web`, and a **Phone Access** tab appears in Settings with QR codes, passwords, tunnels and notifications.

<p align="center">
  <img src="docs/assets/interface.jpg" alt="DSH UI on the phone" width="100%">
</p>

## ✨ Highlights

1. **One package, one settings page.** No separate core and adapter, no account, no server required up front. Mobile layout, QR codes, passwords, tunnels, notifications and ports all live on that one page.
2. **Scan and go on your LAN.** The local address is detected for you. Under WSL it picks the Windows physical adapter, so it never hands your phone an address it cannot reach.
3. **Three routes, picked per situation.** Direct on the same Wi-Fi, your own relay when you are away, or Tailcat hole punching when you do not want to run a server.
4. **Authentication stays on your computer.** The relay only moves bytes. Passwords, cookies and the `Host → loopback` rewrite all happen in the local proxy. Public detection fails closed: any host it cannot classify is treated as public, so a different domain is not a way around the password.
5. **Rate limiting against brute force.** Five failures within 60 seconds from one IP locks it for 60 seconds. More than 50 global failures in a minute triggers a short global lock, which covers distributed scanning.
6. **Transport work that shows.** Large JSON responses are compressed on the fly with gzip or brotli, so long session histories stop saturating your uplink. The page's EventSources are multiplexed into a single WebSocket, dodging the six-connection-per-origin limit of HTTP/1.1.
7. **Notifications that pick their moment.** Five event kinds — question, plan review, approval, done, failure — each switchable. Nothing pops while the page is in the foreground, and system notifications arrive when the phone is locked.
8. **An optional app.** Tauri shell on macOS and Windows, a native Kotlin shell on Android, with a multi-computer address book, split view and a session overview. The browser works without it. See [app/README.md](app/README.md).

## 🚀 Quick start

**Requires** Node ≥ 22 and a working DeepSeek Harness install. If `dsh` is not on your PATH:

```sh
npm install -g @deepseek-ai/dsh    # check with: dsh --version
```

```sh
# 1. install the plugin
dsh plugin --profile web add dsh-pocket-plugin -w

# 2. restart dsh web
npx @deepseek-ai/dsh web
```

Open **Settings**. A **Phone Access** entry now sits next to General and Models:

<p align="center">
  <img src="docs/assets/entry.jpg" alt="Phone Access entry" width="70%">
</p>

Put the phone on the same Wi-Fi, scan the **LAN** QR code, enter the LAN password shown on the page, and you are looking at your computer's DSH.

Upgrade later:

```sh
dsh plugin --profile web update dsh-pocket-plugin --latest -w
```

> The trailing `-w` works around the pnpm 9 workspace-root restriction. Always restart `dsh web` afterwards — a running process does not hot-reload the plugin.

## 🔌 Three ways to connect

| Route | Path | When | Needs |
| --- | --- | --- | --- |
| **LAN** | phone → `http://<lan-ip>:3081` | same Wi-Fi | LAN password, can be disabled |
| **Self-hosted relay** | phone → your nginx → relay → outbound WSS → computer | away, with a server | a Node 22 server |
| **Tailcat** | direct hole punching between phone and computer | away, no server | the toggle plus one-time pairing |

The computer always dials out, so no public IP and no port forwarding are needed. The relay address is fixed per instance and survives restarts. Deployment steps are in [`server/README.md`](./server/README.md).

## 🔐 Security model

DSH runs code on your computer, so the defaults close the door first.

- **Public access is off by default.** Every enable requires accepting the security disclaimer, and the server validates that flag — the front end cannot skip it.
- **The LAN requires a password by default.** You can turn it off, which only affects same-network devices.
- **Public access always requires a password.** A 16-character alphanumeric PIN is generated by default; custom pins accept the length range from `package.json`. The public PIN is **not auto-rotated** — rotate it yourself from the settings page.
- **Sessions last 30 days** in a cookie bound to the `dsh web` process. Restart or update the host and you sign in once more.
- **Secrets stay local** in `$DSH_HOME/dsh-pocket/` (`token`, `token-lan`, `settings.json`) with `0600` permissions. The settings page never echoes them back.
- **Rate limiting** as described above, with counters cleared after a successful sign-in.

> Do not hand the QR code, the public URL or the password to anyone else. Turn public access off when you are done. Do not enable it on networks you do not control.

## 🗂 Architecture

```
        phone (browser / app)
                 │
      ┌──────────┴───────────┐
      │ LAN over http        │ public: relay wss / Tailcat
      ▼                      ▼
┌─────────────────────────────────────────────────┐
│ computer                                        │
│  lib/proxy.mjs   header rewrite + auth + gzip   │
│        │ 127.0.0.1:3080                         │
│  dsh web (DeepSeek Harness)                     │
│                                                 │
│  lib/relay-client.mjs ──outbound WSS──▶ server/relay.mjs
└─────────────────────────────────────────────────┘
```

The settings page and mobile layout in `client/` talk to the local plugin over WebSocket RPC. The plugin proxies to `dsh web` and opens a relay or Tailcat tunnel when asked. `bin/` is an equivalent standalone CLI, and `server/` is the relay deployed on your own box.

## 🛠 Development

```sh
npm install
node client/build.mjs   # rebuild after editing client/
npm test                # unit tests and guards
npm run check           # pre-commit gate
```

Read [AGENTS.md](./AGENTS.md) before contributing: engineering rules, the architecture map, the backlog, the test strategy and the pitfall log all live there.

## 🐛 Something broke?

Check the FAQ in the Chinese README, then [the pitfall log](./docs/CHANGE_CHECKLIST-PITFALLS.md) — only problems hit twice get written down there, so the hit rate is decent.

Still stuck? **Hand the code to your AI**, let it read and reason about a fix, and have it file the issue for you. That would make our day. A pull request would make our week.

Please include reproduction steps, your OS and Node version, and the full error text. "It does not work" leaves even a very smart AI guessing.

## 🤝 Credits and provenance

> **About this package**: `dsh-pocket-plugin` is a fork of [shaobeichen/dsh-pocket](https://github.com/shaobeichen/dsh-pocket), modified here and maintained independently in this repository. It is not an official release of the upstream project. Upstream badges and release assets do not apply to this package.

- The mobile layout is ported from `dsh-web-mobile` (MIT, GPL-compatible). Its notice is kept in `client/mobile/LICENSE.dsh-web-mobile`.
- Public access uses a self-hosted relay or Tailcat hole punching, with no third-party tunnel binary.

## 📄 License

[GPL-2.0](./LICENSE). Use, modify and redistribute freely. Modified versions must stay under the same license and keep the copyright notices. The `LICENSE` text is authoritative.