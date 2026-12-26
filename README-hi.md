<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · हिन्दी · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> प्रत्येक टूल कार्ड को फिर से तैयार करने के साथ, पूर्ण डीएसएच सत्र प्रवाह का मूल पुनर्निर्माण। प्रत्येक चल रहे सत्र और वर्तमान सत्र की प्रगति, सब एक नज़र में।

## ## सामग्री

- - [डिज़ाइन सिद्धांत](#डिज़ाइन-सिद्धांत) · [स्क्रीनशॉट](#स्क्रीनशॉट) · [डाउनलोड](#डाउनलोड) · [पहला रन](#पहला-रन)
- - [संबंधित रिपॉजिटरी](#संबंधित-रिपॉजिटरी) · [विकास](#विकास) · [सुरक्षा](#सुरक्षा) · [सहायता प्राप्त करना](#सहायता प्राप्त करना)

## ## डिज़ाइन सिद्धांत

### ### संपूर्ण DSH प्रवाह को मूल कोड में लाएँ, किसी रैपर में नहीं

हमने संपूर्ण DSH सत्र प्रवाह का पुनर्निर्माण किया। प्रत्येक टूल कार्ड को मूल दृश्य के रूप में तैयार किया जाता है: फ़ाइल पढ़ना और लिखना, खोज, शेल कमांड, प्रश्न, कार्य पेड़, एमसीपी कॉल, अंतर हाइलाइट्स, कोड हाइलाइट्स, एएनएसआई आउटपुट और छवि कार्ड। पहले स्ट्रीम किए गए टोकन से लेकर अंतिम टूल परिणाम तक, सब कुछ मूल रूप से प्रस्तुत होता है। फ़ोन एक नेटिव शेल चलाता है: सत्र प्रवाह और टूल कार्ड बिना किसी वेबव्यू के, कोटलिन व्यूज़ द्वारा तैयार किए जाते हैं।

### ### प्रगति आप एक नज़र में पढ़ सकते हैं

प्रत्येक चालू सत्र अवलोकन और ड्रॉअर में अपनी समग्र प्रगति दिखाता है। वर्तमान सत्र के अंदर, कार्य सूचियाँ, उप-एजेंट पेड़, लक्ष्य और टीम कार्य एक साथ दिखाई देते हैं, सारांश बार और निचला ओवरले प्रत्येक एक अलग स्तर का विवरण दिखाता है। आपको टैप करने या रीफ़्रेश होने तक प्रतीक्षा करने की आवश्यकता नहीं है। प्रगति आपके पास आती है।

### ### अधिक हाइलाइट्स

- - **स्प्लिट स्क्रीन और सत्र अवलोकन।** डेस्कटॉप पर, प्रत्येक मशीन को एक मूल चाइल्ड विंडो मिलती है जिसे आप खींच सकते हैं और आकार बदल सकते हैं। एक क्लिक प्रत्येक चालू सत्र को स्वचालित ग्रिड के रूप में प्रस्तुत करता है।
- - **मल्टी-मशीन एड्रेस बुक।** प्रत्येक मशीन तीन लाइनें रखती है: LAN, रिले और टेलकैट, प्रत्येक का अपना पासवर्ड और विलंबता होती है। LAN पहले आता है, और जब आप घर पहुंचते हैं तो क्लाइंट स्वचालित रूप से वापस स्विच हो जाता है।
- - **नेटिव एंड्रॉइड शेल।** शीर्ष बार, ड्रॉअर, सेटिंग्स और चैट पेज कोटलिन व्यू हैं। पांच अधिसूचना प्रकारों में लॉक स्क्रीन सहित अलग-अलग स्विच और चैनल होते हैं।
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## स्क्रीनशॉट

### ### फ़ोन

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

### ### डेस्कटॉप

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## डाउनलोड करना

> **डाउनलोड करने से पहले संस्करण देखें।** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [लाइसेंस](./LICENSING.md)

[नवीनतम रिलीज़](https://github.com/yekz/dsh-pocket-app/releases/latest) खोलें और Assets सेक्शन में नीचे दी गई तालिका के अनुसार अपने प्लेटफ़ॉर्म का इंस्टॉलर चुनें।

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

अगर नवीनतम रिलीज़ में आपके प्लेटफ़ॉर्म का इंस्टॉलर नहीं है, तो [GitHub रिलीज़](https://github.com/yekz/dsh-pocket-app/releases) में ऐसी सबसे हाल की रिलीज़ ढूँढें जिसमें वह शामिल हो। अपडेट को टौरी अपडेटर द्वारा सत्यापित किया जाता है।

## ## पहली दौड़

1. अपने कंप्यूटर पर, DSH सेटिंग्स में फ़ोन एक्सेस खोलें। पृष्ठ LAN पता और एक QR कोड दिखाता है।
2. फोन को उसी वाईफाई से कनेक्ट करें। ऐप में कंप्यूटर जोड़ें पर टैप करें और कोड को स्कैन करें।
3. लाइन और पासवर्ड एक साथ सेव होते हैं। मशीन पता पुस्तिका में दिखाई देती है. जब LAN पहुंच योग्य नहीं होता है तो क्लाइंट टेलकैट या रिले पर वापस आ जाता है।

## ## तीन ईमानदार उत्तर

**वेब पेज काम करता है। ऐप क्यों बनाएं?** यह काम करता है, लेकिन प्रत्येक सार्वजनिक-नेटवर्क विज़िट के लिए पूरा पेज लोड करना पड़ता है। स्विचिंग मशीनों का अर्थ है एक और पूर्ण नेविगेशन, और पता पुस्तिका, सत्र और लाइनें सभी पुनः लोड होती हैं। नेटिव शेल सत्र पृष्ठ, ड्रॉअर और सेटिंग्स को नेटिव व्यू से बदल देता है। स्विचिंग मशीनें अब केवल रिले लक्ष्य को बदलती हैं और डेटा को पुनः लोड करती हैं।

**कोई iOS बिल्ड क्यों नहीं है?** लेखक Android का उपयोग करता है। बिल्ड स्क्रिप्ट अभी भी मौजूद है (`npm run ios`) लेकिन रिलीज़ फ़्लो में कभी प्रवेश नहीं किया। यदि आप वास्तविक डिवाइस पर इसका परीक्षण कर सकते हैं तो पीआर का स्वागत है।

**हर प्लेटफ़ॉर्म के लिए एक कोडबेस क्यों नहीं?** हमने पहले इसे आज़माया। शेल और पेज ने एक WebView मुख्य थ्रेड साझा किया और एक दूसरे को धीमा कर दिया। एंड्रॉइड को मूल कोटलिन में स्थानांतरित कर दिया गया। डेस्कटॉप ने वेब शेल रखा। दोनों पक्ष समान रस्ट को व्यावसायिक कार्य कहते हैं।

## ## संबंधित भंडार

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## विकास

आपको नोड 22 या नया और रस्ट टूलचेन की आवश्यकता है। Android को JDK 17, Android SDK और NDK की भी आवश्यकता है। इंजीनियरिंग अनुबंध [AGENTS.md](AGENTS.md) में है।

```sh
सीडी ऐप
एनपीएम इंस्टाल
एनपीएम रन देव # फ्रंटएंड केवल (वाइट)
एनपीएम देव मोड में डेस्कटॉप # डेस्कटॉप ऐप चलाएं (टौरी देव)
npm मैक चलाएं # macOS .app (केवल मैक पर बनाएं)
एनपीएम रन विन # विंडोज़ एनएसआईएस (केवल विंडोज़ पर निर्मित)
एनपीएम रन एंड्रॉइड # एंड्रॉइड एपीके (aarch64)
```

सत्यापित करें और जारी करें:

```sh
सीडी ऐप && एनपीएम रन बिल्ड
सीडी ऐप/एसआरसी-टौरी && कार्गो टेस्ट--लिब
```

> तीन `निर्यात` पंक्तियों को अलग-अलग लिखें। एक पंक्ति में, `$ANDROID_HOME` असाइनमेंट से पहले विस्तारित होता है, `NDK_HOME` `/ndk/...` बन जाता है, और Tauri एक अमान्य Android NDK की रिपोर्ट करता है। macOS और Android बिल्ड समानांतर में नहीं चल सकते। [रिलीज़ फ़्लो](docs/部署/发版流程.md) देखें।

## ## योगदान देना

पहले मौजूदा मुद्दों की जाँच करें. आप क्या बदलने की योजना बना रहे हैं इसका वर्णन करते हुए एक नया अंक खोलें। संपादन से पहले, [AGENTS.md](AGENTS.md) §7 में तीन गेट पास करें। संपादन के बाद, `npm run build` और `cargo test --lib` चलाएँ। मूल दृश्य परिवर्तनों के लिए, नियम 21 के अनुसार एमुलेटर में मुख्य पथ पर चलें।

## ## सुरक्षा

- - पते और पासवर्ड `0600` मोड (केवल वर्तमान उपयोगकर्ता) के साथ ऐप कॉन्फ़िगरेशन निर्देशिका में `servers.json` में रहते हैं।
- - जांच केवल लाइन रीचैबिलिटी की जांच करती है। वे पासवर्ड को मान्य नहीं करते हैं: एक गलत पासवर्ड गलत ऑफ़लाइन स्विच के बजाय लॉगिन पृष्ठ दिखाता है।
- - कनेक्ट होने पर पासवर्ड `?token=` में चला जाता है, और सर्वर इसे कुकी में बदल देता है। पासवर्ड को पता पुस्तिका में खाली छोड़ दें और यदि आप चाहें तो इसे पेज में टाइप करें।
- - कैश साफ़ करने से फ़ोन पर केवल स्थानीय प्रतियां ही हटती हैं। यह कभी भी कंप्यूटर पर फ़ाइलों या सत्रों को नहीं छूता।

सुरक्षा ऑडिट [docs/安全/](docs/安全/) में होते हैं।

## ## मदद प्राप्त करें

[GitHub मुद्दे](https://github.com/yekz/dsh-pocket-app/issues) पर एक मुद्दा खोलें। पुनरुत्पादन चरण, फ़ोन मॉडल और Android संस्करण शामिल करें। मूल शेल समस्याओं के लिए, यह लॉग जोड़ें:

```sh
एडीबी शेल कैट /डेटा/डेटा/com.yekz.dshpocket/pocket-log.txt
```

## ## लाइसेंस

[MITNC-1.0](./LICENSE). तृतीय पक्ष की सामग्री पर उसके मूल लाइसेंस लागू हैं। [↗](./THIRD_PARTY_NOTICES.md)
