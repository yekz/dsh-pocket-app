<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle" style="vertical-align: middle; margin-right: 12px;">DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · العربية · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> إعادة بناء أصلية لتدفق جلسة DSH الكاملة، مع إعادة رسم كل بطاقة أداة. التقدم المحرز في كل جلسة تشغيل والجلسة الحالية، كل ذلك في لمحة.

## ## محتويات

- - [مبادئ التصميم](#مبادئ-التصميم) · [لقطات الشاشة](#لقطات الشاشة) · [التنزيل](#تنزيل) · [التشغيل الأول](#التشغيل الأول)
- - [المستودعات ذات الصلة](#المستودعات ذات الصلة) · [التطوير](#التطوير) · [الأمان](#الأمان) · [الحصول على المساعدة](#الحصول على المساعدة)

## ## مبادئ التصميم

### ### قم بإحضار تدفق DSH بالكامل إلى التعليمات البرمجية الأصلية، وليس إلى غلاف

لقد قمنا بإعادة بناء التدفق الكامل لجلسة DSH. يتم رسم كل بطاقة أداة كعرض أصلي: قراءة الملف وكتابته، والبحث، وأوامر الصدفة، والأسئلة، وأشجار المهام، واستدعاءات MCP، وإبرازات الفرق، وإبرازات التعليمات البرمجية، ومخرجات ANSI، وبطاقات الصور. بدءًا من أول رمز متدفق وحتى نتيجة الأداة الأخيرة، يتم عرض كل شيء محليًا. يدير الهاتف غلافًا أصليًا: يتم رسم تدفق الجلسة وبطاقات الأدوات بواسطة Kotlin Views، بدون WebView.

### ### التقدم الذي يمكنك قراءته في لمحة

تُظهر كل جلسة تشغيل التقدم الإجمالي في النظرة العامة والدرج. داخل الجلسة الحالية، تظهر قوائم المهام وأشجار الوكلاء الفرعيين والأهداف ومهام الفريق جنبًا إلى جنب، حيث يعرض كل من شريط الملخص والتراكب السفلي مستوى مختلفًا من التفاصيل. لا تحتاج إلى النقر أو انتظار التحديث. التقدم يأتي إليك.

### ### المزيد من النقاط البارزة

- - **شاشة مقسمة ونظرة عامة على الجلسة.** على سطح المكتب، يحصل كل جهاز على نافذة فرعية أصلية يمكنك سحبها وتغيير حجمها. نقرة واحدة تحدد كل جلسة تشغيل كشبكة تلقائية.
- - **دفتر عناوين متعدد الأجهزة.** يحتفظ كل جهاز بما يصل إلى ثلاثة أسطر: LAN، وRelay، وTailcat، ولكل منها كلمة مرور خاصة به وزمن الاستجابة. تأتي الشبكة المحلية (LAN) في المقام الأول، ويقوم العميل بالتبديل مرة أخرى تلقائيًا عندما تصل إلى المنزل.
- - **هيكل Android الأصلي.** الشريط العلوي والدرج والإعدادات وصفحة الدردشة هي طرق عرض Kotlin. تحتوي خمسة أنواع من الإشعارات على مفاتيح وقنوات منفصلة، ​​بما في ذلك شاشة القفل.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## لقطات الشاشة

### ### هاتف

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

### ### سطح المكتب

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## تحميل

يتم إنشاء حزم سطح المكتب على الجهاز الذي ينتجها. احصل على الحزمة الخاصة بالنظام الأساسي الخاص بك من الإصدار الخاص به.

| Platform | Version | Package |
| --- | --- | --- |
| Android (arm64) | 4.0.7 | [dsh-pocket-android-arm64.apk](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-android-arm64.apk) |
| macOS (Apple Silicon) | 4.0.7 | [dsh-pocket-macos-arm64.dmg](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-macos-arm64.dmg) |
| Windows (x64) | 4.0.7 | [dsh-pocket-windows-x64-setup.exe](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-windows-x64-setup.exe) |

جميع الإصدارات موجودة على [إصدارات GitHub](https://github.com/yekz/dsh-pocket-app/releases). يتم التحقق من التحديثات بواسطة مُحدِّث Tauri.

## ##التشغيل الأول

1. على جهاز الكمبيوتر الخاص بك، افتح الوصول إلى الهاتف في إعدادات DSH. تعرض الصفحة عنوان LAN ورمز QR.
2. قم بتوصيل الهاتف بنفس شبكة WiFi. انقر فوق إضافة جهاز كمبيوتر في التطبيق وقم بمسح الرمز ضوئيًا.
3. يتم حفظ الخط وكلمة المرور معًا. يظهر الجهاز في دفتر العناوين. يعود العميل إلى Tailcat أو يرحل عندما يتعذر الوصول إلى الشبكة المحلية (LAN).

## ## ثلاث إجابات صادقة

**صفحة الويب تعمل. لماذا نبني تطبيقًا؟** إنه يعمل، لكن كل زيارة للشبكة العامة تكلف تحميل صفحة كاملة. يعني تبديل الأجهزة تنقلًا كاملاً آخر، وإعادة تحميل دفتر العناوين والجلسات والخطوط. يستبدل الغلاف الأصلي صفحة الجلسة والدرج والإعدادات بعروض أصلية. تعمل أجهزة التبديل الآن على تغيير هدف الترحيل وإعادة تحميل البيانات فقط.

** لماذا لا يوجد إصدار iOS؟ ** المؤلف يستخدم Android. لا يزال البرنامج النصي للإنشاء موجودًا (`npm run ios`) ولكنه لم يدخل مطلقًا في تدفق الإصدار. نرحب بالعلاقات العامة إذا كان بإمكانك اختباره على جهاز حقيقي.

**لماذا لا توجد قاعدة بيانات واحدة لكل منصة؟** لقد جربنا ذلك أولاً. شاركت الصدفة والصفحة موضوعًا رئيسيًا واحدًا لـ WebView وأبطأ كل منهما الآخر. انتقل Android إلى Kotlin الأصلي. احتفظ سطح المكتب بقشرة الويب. كلا الجانبين يطلقان على نفس وظائف أعمال الصدأ.

## ## المستودعات ذات الصلة

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## تطوير

أنت بحاجة إلى Node 22 أو الأحدث وسلسلة أدوات Rust. يحتاج Android أيضًا إلى JDK 17 وAndroid SDK وNDK. العقد الهندسي موجود في [AGENTS.md](AGENTS.md).

```sh
تطبيق القرص المضغوط
تثبيت npm
npm run dev # الواجهة الأمامية فقط (vite)
npm تشغيل تطبيق سطح المكتب # سطح المكتب في وضع التطوير (tauri dev)
npm run mac # macOS .app (مُصمم على نظام Mac فقط)
npm run win # Windows NSIS (معتمد على Windows فقط)
تشغيل npm android # Android APK (aarch64)
```

التحقق والإفراج:

```sh
تطبيق cd && npm run build
cd app/src-tauri && اختبار الشحن --lib
```

> اكتب أسطر "التصدير" الثلاثة بشكل منفصل. في سطر واحد، يتم توسيع `$ANDROID_HOME` قبل التعيين، ويصبح `NDK_HOME` `/ndk/...`، ويبلغ Tauri عن Android NDK غير صالح. لا يمكن تشغيل إصدارات macOS وAndroid بالتوازي. راجع [تدفق الإصدار](docs/部署/发版流程.md).

## ## المساهمة

تحقق من المشكلات الموجودة أولاً. افتح عددًا جديدًا يصف ما تخطط لتغييره. قبل التحرير، مرر البوابات الثلاثة في [AGENTS.md](AGENTS.md) §7. بعد التحرير، قم بتشغيل npm run build وcargo test --lib. بالنسبة لتغييرات العرض الأصلي، اتبع المسار الرئيسي في المحاكي كما هو مطلوب بموجب القاعدة 21.

## ## حماية

- - العناوين وكلمات المرور موجودة في "servers.json" في دليل تكوين التطبيق مع الوضع "0600" (المستخدم الحالي فقط).
- - تتحقق المجسات فقط من إمكانية الوصول إلى الخط. إنهم لا يتحققون من صحة كلمات المرور: تعرض كلمة المرور الخاطئة صفحة تسجيل الدخول بدلاً من مفتاح تبديل غير متصل خاطئ.
- - تنتقل كلمة المرور إلى `?token=` عند الاتصال، ويقوم الخادم بتحويلها إلى ملف تعريف ارتباط. اترك كلمة المرور فارغة في دفتر العناوين واكتبها في الصفحة إذا كنت تفضل ذلك.
- - يؤدي مسح ذاكرة التخزين المؤقت إلى إزالة النسخ المحلية الموجودة على الهاتف فقط. لا يمس أبدًا الملفات أو الجلسات الموجودة على الكمبيوتر.

عمليات التدقيق الأمني ​​موجودة في [docs/安全/](docs/安全/).

## ## الحصول على المساعدة

افتح مشكلة في [مشكلات GitHub](https://github.com/yekz/dsh-pocket-app/issues). قم بتضمين خطوات الاستنساخ وطراز الهاتف وإصدار Android. بالنسبة لمشاكل الصدفة الأصلية، أضف هذا السجل:

```sh
بنك التنمية الآسيوي شل القط /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## رخصة

[GPL-2.0](LICENSE).
