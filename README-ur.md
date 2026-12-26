<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · اردو · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> مکمل DSH سیشن فلو کی مقامی تعمیر نو، ہر ٹول کارڈ کے ساتھ دوبارہ تیار کیا جاتا ہے۔ ہر چلنے والے سیشن اور موجودہ سیشن کے لیے پیش رفت، سب کچھ ایک نظر میں۔

## ## مشمولات

- - [ڈیزائن کے اصول](#design-principles) · [Screenshots](#screenshots) · [Download](#download) · [پہلا دوڑ](#first-run)
- - [متعلقہ ریپوزٹریز](#related-repositories) · [ترقیاتی](#development) · [سیکیورٹی](#سیکیورٹی) · [مدد حاصل کرنا](#getting-help)

## ## ڈیزائن کے اصول

### ### پورے DSH بہاؤ کو مقامی کوڈ میں لائیں، ریپر میں نہیں۔

ہم نے مکمل DSH سیشن فلو کو دوبارہ بنایا۔ ہر ٹول کارڈ کو مقامی منظر کے طور پر تیار کیا جاتا ہے: فائل پڑھتی اور لکھتی ہے، تلاش، شیل کمانڈز، سوالات، ٹاسک ٹری، MCP کالز، ڈیف ہائی لائٹس، کوڈ ہائی لائٹس، ANSI آؤٹ پٹ، اور امیج کارڈز۔ پہلے اسٹریم شدہ ٹوکن سے لے کر آخری ٹول کے نتیجے تک، سب کچھ مقامی طور پر پیش ہوتا ہے۔ فون ایک مقامی شیل چلاتا ہے: سیشن فلو اور ٹول کارڈز کوٹلن ویوز کے ذریعہ تیار کیے جاتے ہیں، بغیر کسی ویب ویو کے۔

### ### پیش رفت آپ ایک نظر میں پڑھ سکتے ہیں۔

ہر چل رہا سیشن جائزہ اور دراز میں اپنی مجموعی پیشرفت کو ظاہر کرتا ہے۔ موجودہ سیشن کے اندر، کام کی فہرستیں، ذیلی درخت، اہداف، اور ٹیم کے کام ساتھ ساتھ نظر آتے ہیں، سمری بار اور نیچے کے اوورلے کے ساتھ ہر ایک مختلف سطح کی تفصیل دکھاتا ہے۔ آپ کو ٹیپ کرنے یا ریفریش ہونے کا انتظار کرنے کی ضرورت نہیں ہے۔ ترقی آپ کے پاس آتی ہے۔

### ### مزید جھلکیاں

- - **اسپلٹ اسکرین اور سیشن کا جائزہ۔** ڈیسک ٹاپ پر، ہر مشین کو ایک مقامی چائلڈ ونڈو ملتی ہے جسے آپ گھسیٹ کر سائز تبدیل کرسکتے ہیں۔ ایک کلک ہر چلنے والے سیشن کو خودکار گرڈ کے طور پر پیش کرتا ہے۔
- - **ملٹی مشین ایڈریس بک۔** ہر مشین تین لائنوں تک رکھتی ہے: LAN، relay، اور Tailcat، ہر ایک اپنے پاس ورڈ اور تاخیر کے ساتھ۔ LAN پہلے آتا ہے، اور جب آپ گھر پہنچتے ہیں تو کلائنٹ خود بخود واپس آ جاتا ہے۔
- - **مقامی اینڈرائیڈ شیل۔** ٹاپ بار، دراز، سیٹنگز، اور چیٹ پیج کوٹلن ویوز ہیں۔ نوٹیفکیشن کی پانچ اقسام میں الگ الگ سوئچ اور چینلز ہوتے ہیں، بشمول لاک اسکرین پر۔
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## اسکرین شاٹس

### ### فون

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

### ### ڈیسک ٹاپ

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## ڈاؤن لوڈ کریں۔

> **ڈاؤن لوڈ سے پہلے ورژن دیکھیں۔** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [لائسنس](./LICENSING.md)

[تازہ ترین ریلیز](https://github.com/yekz/dsh-pocket-app/releases/latest) کھولیں اور Assets سیکشن میں نیچے دی گئی جدول کے مطابق اپنے پلیٹ فارم کی انسٹالر فائل منتخب کریں۔

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

اگر تازہ ترین ریلیز میں آپ کے پلیٹ فارم کی انسٹالر فائل نہیں ہے تو [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases) میں وہ سب سے نئی ریلیز تلاش کریں جس میں یہ فائل موجود ہو۔ Tauri اپڈیٹر کے ذریعہ اپ ڈیٹس کی تصدیق کی جاتی ہے۔

## ## پہلی دوڑ

1. اپنے کمپیوٹر پر، DSH سیٹنگز میں فون تک رسائی کھولیں۔ صفحہ LAN ایڈریس اور QR کوڈ دکھاتا ہے۔
2. فون کو اسی وائی فائی سے جوڑیں۔ ایپ میں کمپیوٹر شامل کریں پر ٹیپ کریں اور کوڈ اسکین کریں۔
3. لائن اور پاس ورڈ ایک ساتھ محفوظ ہیں۔ مشین ایڈریس بک میں ظاہر ہوتی ہے۔ LAN ناقابل رسائی ہونے پر کلائنٹ ٹیل کیٹ یا ریلے پر واپس آجاتا ہے۔

## ## تین ایماندار جوابات

** ویب صفحہ کام کرتا ہے۔ ایک ایپ کیوں بنائیں؟** یہ کام کرتا ہے، لیکن ہر عوامی نیٹ ورک کے دورے پر پورے صفحے کا بوجھ پڑتا ہے۔ سوئچنگ مشینوں کا مطلب ہے ایک اور مکمل نیویگیشن، اور ایڈریس بک، سیشنز، اور لائنیں سبھی دوبارہ لوڈ ہوتی ہیں۔ مقامی شیل سیشن کے صفحے، دراز، اور ترتیبات کو مقامی مناظر سے بدل دیتا ہے۔ سوئچنگ مشینیں اب صرف ریلے کے ہدف کو تبدیل کرتی ہیں اور ڈیٹا کو دوبارہ لوڈ کرتی ہیں۔

**کوئی iOS کی تعمیر کیوں نہیں ہے؟** مصنف اینڈرائیڈ استعمال کرتا ہے۔ بلڈ اسکرپٹ اب بھی موجود ہے (`npm run ios`) لیکن ریلیز کے بہاؤ میں کبھی داخل نہیں ہوا۔ PRs کا خیرمقدم ہے اگر آپ اسے حقیقی ڈیوائس پر آزما سکتے ہیں۔

**ہر پلیٹ فارم کے لیے ایک کوڈبیس کیوں نہیں؟** ہم نے اسے پہلے آزمایا۔ شیل اور صفحہ نے ایک WebView مین تھریڈ کا اشتراک کیا اور ایک دوسرے کو سست کر دیا۔ اینڈرائیڈ مقامی کوٹلن میں چلا گیا۔ ڈیسک ٹاپ نے ویب شیل رکھا۔ دونوں فریق ایک ہی زنگ کے کاروباری افعال کو کہتے ہیں۔

## ## متعلقہ ذخیرے

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## ترقی

آپ کو نوڈ 22 یا اس سے جدید تر اور رسٹ ٹول چین کی ضرورت ہے۔ Android کو JDK 17، Android SDK، اور NDK کی بھی ضرورت ہے۔ انجینئرنگ کا معاہدہ [AGENTS.md](AGENTS.md) میں ہے۔

```sh
سی ڈی ایپ
این پی ایم انسٹال کریں۔
این پی ایم رن دیو # فرنٹ اینڈ صرف (وائٹ)
npm ڈیو موڈ میں ڈیسک ٹاپ # ڈیسک ٹاپ ایپ چلائیں (ٹوری دیو)
npm چلائیں mac # macOS .app (صرف میک پر بنائیں)
npm run win # Windows NSIS (صرف ونڈوز پر بنائیں)
npm چلائیں android # Android APK (aarch64)
```

تصدیق کریں اور جاری کریں:

```sh
سی ڈی ایپ اور این پی ایم رن بلڈ
cd app/src-tauri && کارگو ٹیسٹ --lib
```

> تینوں `برآمد` لائنوں کو الگ الگ لکھیں۔ ایک لائن پر، `$ANDROID_HOME` تفویض سے پہلے پھیلتا ہے، `NDK_HOME` `/ndk/...` بن جاتا ہے، اور Tauri ایک غلط Android NDK کی اطلاع دیتا ہے۔ macOS اور Android کی تعمیرات متوازی نہیں چل سکتیں۔ [ریلیز کا بہاؤ](دستاویزات/部署/发版流程.md) دیکھیں۔

## ## تعاون کرنا

پہلے موجودہ مسائل کو چیک کریں۔ ایک نیا شمارہ کھولیں جس میں یہ بیان کیا جائے کہ آپ کیا تبدیل کرنا چاہتے ہیں۔ ترمیم کرنے سے پہلے، [AGENTS.md](AGENTS.md) §7 میں تین گیٹ پاس کریں۔ ترمیم کرنے کے بعد، `npm run build` اور `cargo test --lib` چلائیں۔ مقامی منظر کی تبدیلیوں کے لیے، اصول 21 کے مطابق ایمولیٹر میں مرکزی راستے پر چلیں۔

## ## سیکیورٹی

- - ایڈریسز اور پاس ورڈ `0600` (صرف موجودہ صارف) کے ساتھ ایپ کنفگ ڈائرکٹری میں `servers.json` میں رہتے ہیں۔
- - تحقیقات صرف لائن تک رسائی کی جانچ کرتی ہیں۔ وہ پاس ورڈ کی توثیق نہیں کرتے ہیں: غلط پاس ورڈ غلط آف لائن سوئچ کے بجائے لاگ ان صفحہ دکھاتا ہے۔
- - کنیکٹ پر پاس ورڈ `?token=` میں جاتا ہے، اور سرور اسے کوکی میں بدل دیتا ہے۔ ایڈریس بک میں پاس ورڈ کو خالی چھوڑ دیں اور اگر آپ چاہیں تو اسے صفحہ میں ٹائپ کریں۔
- - کیشے کو صاف کرنے سے فون پر موجود مقامی کاپیاں ہی ہٹ جاتی ہیں۔ یہ کمپیوٹر پر فائلوں یا سیشنز کو کبھی نہیں چھوتا ہے۔

سیکیورٹی آڈٹ [docs/安全/](docs/安全/) میں ہیں۔

## ## مدد حاصل کرنا

[GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues) پر ایک مسئلہ کھولیں۔ تولیدی مراحل، فون ماڈل، اور اینڈرائیڈ ورژن شامل کریں۔ مقامی شیل کے مسائل کے لیے، اس لاگ کو شامل کریں:

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## لائسنس

[MITNC-1.0](./LICENSE). تیسرے فریق کے مواد پر اصل لائسنس لاگو ہیں۔ [↗](./THIRD_PARTY_NOTICES.md)
