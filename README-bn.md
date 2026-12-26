<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · বাংলা · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> প্রতিটি টুল কার্ড পুনরায় আঁকা সহ সম্পূর্ণ DSH সেশন প্রবাহের একটি নেটিভ পুনর্নির্মাণ। প্রতিটি চলমান সেশন এবং বর্তমানের জন্য অগ্রগতি, সব এক নজরে।

## ## বিষয়বস্তু

- - [ডিজাইন নীতিগুলি](#ডিজাইন-নীতি) · [স্ক্রিনশট](#স্ক্রিনশট) · [ডাউনলোড](#ডাউনলোড) · [প্রথম দৌড়](#প্রথম-রান)
- - [সম্পর্কিত সংগ্রহস্থল](#সম্পর্কিত-আধার) · [উন্নয়ন](#উন্নয়ন) · [নিরাপত্তা](#নিরাপত্তা) · [সহায়তা পাওয়া](#গেটিং-হেল্প)

## ## ডিজাইনের নীতি

### ### পুরো DSH ফ্লোকে নেটিভ কোডে আনুন, একটি মোড়ক নয়

আমরা সম্পূর্ণ DSH সেশন ফ্লো পুনর্নির্মাণ করেছি। প্রতিটি টুল কার্ড একটি নেটিভ ভিউ হিসাবে আঁকা হয়: ফাইল রিড এবং রাইট, সার্চ, শেল কমান্ড, প্রশ্ন, টাস্ক ট্রি, এমসিপি কল, ডিফ হাইলাইট, কোড হাইলাইট, ANSI আউটপুট এবং ইমেজ কার্ড। প্রথম স্ট্রিম করা টোকেন থেকে শেষ টুল ফলাফল পর্যন্ত, সবকিছুই নেটিভভাবে রেন্ডার হয়। ফোনটি একটি নেটিভ শেল চালায়: সেশন ফ্লো এবং টুল কার্ডগুলি Kotlin Views দ্বারা আঁকা হয়, কোন WebView ছাড়াই।

### ### অগ্রগতি আপনি এক নজরে পড়তে পারেন

প্রতিটি চলমান সেশন ওভারভিউ এবং ড্রয়ারে তার সামগ্রিক অগ্রগতি দেখায়। বর্তমান সেশনের অভ্যন্তরে, টাস্ক লিস্ট, সাবএজেন্ট ট্রি, লক্ষ্য এবং টিম টাস্কগুলি পাশাপাশি প্রদর্শিত হয়, সারাংশ বার এবং নীচের ওভারলে প্রতিটি আলাদা স্তরের বিশদ দেখায়। আপনাকে ট্যাপ করতে হবে না বা রিফ্রেশের জন্য অপেক্ষা করতে হবে না। উন্নতি আপনার কাছে আসে।

### ### আরও হাইলাইট

- - **স্প্লিট স্ক্রিন এবং সেশন ওভারভিউ।** ডেস্কটপে, প্রতিটি মেশিন একটি নেটিভ চাইল্ড উইন্ডো পায় যা আপনি টেনে আনতে এবং আকার পরিবর্তন করতে পারেন। একটি ক্লিক প্রতিটি চলমান সেশনকে একটি স্বয়ংক্রিয় গ্রিড হিসাবে তুলে ধরে।
- - **মাল্টি-মেশিন অ্যাড্রেস বুক।** প্রতিটি মেশিন তিনটি লাইন পর্যন্ত রাখে: ল্যান, রিলে এবং টেলক্যাট, প্রতিটির নিজস্ব পাসওয়ার্ড এবং লেটেন্সি। LAN প্রথমে আসে এবং ক্লায়েন্ট স্বয়ংক্রিয়ভাবে ফিরে যায় যখন আপনি বাড়িতে যান।
- - **নেটিভ অ্যান্ড্রয়েড শেল।** উপরের বার, ড্রয়ার, সেটিংস এবং চ্যাট পেজ হল কোটলিন ভিউ। লক স্ক্রীন সহ পাঁচটি বিজ্ঞপ্তি প্রকারের আলাদা সুইচ এবং চ্যানেল রয়েছে।
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## স্ক্রিনশট

### ### ফোন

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

### ### ডেস্কটপ

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## ডাউনলোড করুন

> **ডাউনলোডের আগে সংস্করণ যাচাই করুন।** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [লাইসেন্স](./LICENSING.md)

[সর্বশেষ রিলিজ](https://github.com/yekz/dsh-pocket-app/releases/latest) খুলে Assets বিভাগ থেকে নিচের তালিকা অনুযায়ী আপনার প্ল্যাটফর্মের ইনস্টলারটি বেছে নিন।

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

সর্বশেষ রিলিজে আপনার প্ল্যাটফর্মের ইনস্টলার না থাকলে, [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases)-এ সেটি আছে এমন সবচেয়ে সাম্প্রতিক রিলিজটি খুঁজুন। আপডেটগুলি Tauri আপডেটার দ্বারা যাচাই করা হয়।

## ## প্রথম রান

1. আপনার কম্পিউটারে, DSH সেটিংসে ফোন অ্যাক্সেস খুলুন। পৃষ্ঠাটি LAN ঠিকানা এবং একটি QR কোড দেখায়।
2. ফোনটিকে একই ওয়াইফাইতে সংযুক্ত করুন৷ অ্যাপে কম্পিউটার যোগ করুন আলতো চাপুন এবং কোডটি স্ক্যান করুন।
3. লাইন এবং পাসওয়ার্ড একসাথে সংরক্ষণ করা হয়. মেশিন ঠিকানা বই প্রদর্শিত. যখন LAN পৌঁছানো যায় না তখন ক্লায়েন্ট টেলক্যাট বা রিলেতে ফিরে যায়।

## ## তিনটি সৎ উত্তর

** ওয়েব পেজ কাজ করে. কেন একটি অ্যাপ তৈরি করবেন?** এটি কাজ করে, কিন্তু প্রতিটি পাবলিক-নেটওয়ার্ক ভিজিটের জন্য একটি সম্পূর্ণ পৃষ্ঠা লোড খরচ হয়। স্যুইচিং মেশিন মানে আরেকটি পূর্ণ নেভিগেশন, এবং ঠিকানা বই, সেশন এবং লাইন সব পুনরায় লোড হয়। নেটিভ শেল সেশন পৃষ্ঠা, ড্রয়ার এবং সেটিংসকে নেটিভ ভিউ দিয়ে প্রতিস্থাপন করে। সুইচিং মেশিন এখন শুধুমাত্র রিলে লক্ষ্য পরিবর্তন করে এবং ডেটা পুনরায় লোড করে।

**কোনও iOS বিল্ড নেই কেন?** লেখক অ্যান্ড্রয়েড ব্যবহার করেন। বিল্ড স্ক্রিপ্ট এখনও আছে (`npm রান ios`) কিন্তু প্রকাশের প্রবাহে প্রবেশ করেনি। আপনি যদি এটি একটি বাস্তব ডিভাইসে পরীক্ষা করতে পারেন তবে PRs স্বাগত জানাই।

**কেন প্রতিটি প্ল্যাটফর্মের জন্য একটি কোডবেস নয়?** আমরা প্রথমে এটি চেষ্টা করেছি। শেল এবং পৃষ্ঠা একটি ওয়েবভিউ প্রধান থ্রেড ভাগ করেছে এবং একে অপরকে ধীর করেছে। অ্যান্ড্রয়েড স্থানীয় কোটলিনে সরানো হয়েছে। ডেস্কটপ ওয়েব শেল রাখা. উভয় পক্ষই একই মরিচা ব্যবসা ফাংশন কল.

## ## সম্পর্কিত সংগ্রহস্থল

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## উন্নয়ন

আপনার প্রয়োজন নোড 22 বা নতুন এবং মরিচা টুলচেন। Android-এরও JDK 17, Android SDK, এবং NDK প্রয়োজন৷ প্রকৌশল চুক্তি [AGENTS.md](AGENTS.md) এ রয়েছে।

```sh
সিডি অ্যাপ
npm ইনস্টল করুন
npm রান dev # ফ্রন্টএন্ড শুধুমাত্র (vite)
npm ডেভ মোডে ডেস্কটপ # ডেস্কটপ অ্যাপ চালান (টৌরি দেব)
npm চালান mac # macOS .app (শুধুমাত্র একটি ম্যাকে তৈরি করুন)
npm run win # Windows NSIS (শুধুমাত্র উইন্ডোজে তৈরি করুন)
npm চালান android # Android APK (aarch64)
```

যাচাই করুন এবং প্রকাশ করুন:

```sh
সিডি অ্যাপ এবং এনপিএম রান বিল্ড
cd app/src-tauri && কার্গো পরীক্ষা --lib
```

> তিনটি `রপ্তানি` লাইন আলাদাভাবে লিখ। এক লাইনে, `$ANDROID_HOME` অ্যাসাইনমেন্টের আগে প্রসারিত হয়, `NDK_HOME` হয়ে যায় `/ndk/...`, এবং Tauri একটি অবৈধ Android NDK রিপোর্ট করে। macOS এবং Android বিল্ড সমান্তরালভাবে চলতে পারে না। [রিলিজ ফ্লো](ডক্স/部署/发版流程.md) দেখুন।

## ## অবদান

আগে বিদ্যমান সমস্যাগুলি পরীক্ষা করুন। আপনি কি পরিবর্তন করার পরিকল্পনা করছেন তা বর্ণনা করে একটি নতুন সমস্যা খুলুন। সম্পাদনা করার আগে, [AGENTS.md](AGENTS.md) §7 এ তিনটি গেট পাস করুন। সম্পাদনা করার পর, `npm run build` এবং `cargo test --lib` চালান। নেটিভ ভিউ পরিবর্তনের জন্য, নিয়ম 21 অনুসারে একটি এমুলেটরে প্রধান পথটি হাঁটুন।

## ## নিরাপত্তা

- - ঠিকানা এবং পাসওয়ার্ডগুলি `0600` মোড সহ অ্যাপ কনফিগারেশন ডিরেক্টরিতে `servers.json`-এ থাকে (শুধুমাত্র বর্তমান ব্যবহারকারী)।
- - প্রোব শুধুমাত্র লাইনের পৌঁছানোর ক্ষমতা পরীক্ষা করে। তারা পাসওয়ার্ড যাচাই করে না: একটি ভুল পাসওয়ার্ড একটি মিথ্যা অফলাইন সুইচের পরিবর্তে লগইন পৃষ্ঠা দেখায়।
- - সংযোগে পাসওয়ার্ডটি `?টোকেন=`-এ যায় এবং সার্ভার এটিকে কুকিতে পরিণত করে। ঠিকানা বইতে পাসওয়ার্ডটি খালি রাখুন এবং আপনি চাইলে পৃষ্ঠায় টাইপ করুন।
- - ক্যাশে সাফ করা শুধুমাত্র ফোনে স্থানীয় অনুলিপিগুলি সরিয়ে দেয়৷ এটি কম্পিউটারে ফাইল বা সেশন স্পর্শ করে না।

নিরাপত্তা অডিটগুলি [docs/安全/](docs/安全/) এ রয়েছে।

## ## সাহায্য পাচ্ছি

[GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues) এ একটি সমস্যা খুলুন। প্রজনন পদক্ষেপ, ফোন মডেল এবং অ্যান্ড্রয়েড সংস্করণ অন্তর্ভুক্ত করুন। নেটিভ শেল সমস্যার জন্য, এই লগ যোগ করুন:

```sh
adb শেল বিড়াল /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## লাইসেন্স

[MITNC-1.0](./LICENSE). তৃতীয় পক্ষের উপকরণে তাদের মূল লাইসেন্স প্রযোজ্য। [↗](./THIRD_PARTY_NOTICES.md)
