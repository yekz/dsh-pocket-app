<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · Türkçe

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> Her araç kartının yeniden çizilmesiyle, tam DSH oturum akışının yerel olarak yeniden oluşturulması. Bir bakışta her koşu seansındaki ve mevcut seanstaki ilerleme durumu.

## ## İçindekiler

- - [Tasarım ilkeleri](#tasarım ilkeleri) · [Ekran görüntüleri](#ekran görüntüleri) · [İndir](#indir) · [İlk çalıştırma](#ilk çalıştırma)
- - [İlgili depolar](#ilgili-depolar) · [Geliştirme](#geliştirme) · [Güvenlik](#güvenlik) · [Yardım alma](#yardım alma)

## ## Tasarım ilkeleri

### ### DSH akışının tamamını sarmalayıcıya değil yerel koda getirin

DSH oturum akışının tamamını yeniden oluşturduk. Her araç kartı yerel bir Görünüm olarak çizilir: dosya okuma ve yazma, arama, kabuk komutları, sorular, görev ağaçları, MCP çağrıları, fark vurgulamaları, kod vurgulamaları, ANSI çıkışı ve görüntü kartları. Yayınlanan ilk jetondan son araç sonucuna kadar her şey yerel olarak işlenir. Telefon yerel bir kabuk çalıştırıyor: oturum akışı ve araç kartları, WebView olmadan Kotlin Views tarafından çiziliyor.

### ### Bir bakışta okuyabileceğiniz ilerleme

Her koşu seansının genel ilerlemesi genel bakışta ve çekmecede gösterilir. Geçerli oturumda görev listeleri, alt aracı ağaçları, hedefler ve ekip görevleri yan yana görünür; özet çubuğu ve alt katman, her biri farklı düzeyde ayrıntı gösterir. Dokunmanıza veya yenilenmesini beklemenize gerek yok. İlerleme size geliyor.

### ### Daha fazla öne çıkanlar

- - **Bölünmüş ekran ve oturuma genel bakış.** Masaüstünde her makinede, sürükleyip yeniden boyutlandırabileceğiniz yerel bir alt pencere bulunur. Tek bir tıklama, çalışan her oturumu otomatik bir ızgara olarak düzenler.
- - **Çoklu makine adres defteri.** Her makine en fazla üç hattı tutar: LAN, röle ve Tailcat; her birinin kendi şifresi ve gecikme süresi vardır. Önce LAN gelir ve eve döndüğünüzde istemci otomatik olarak geri döner.
- - **Yerel Android kabuğu.** Üst çubuk, çekmece, ayarlar ve sohbet sayfası Kotlin Görünümleridir. Beş bildirim türünün, kilit ekranı da dahil olmak üzere ayrı anahtarları ve kanalları vardır.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## Ekran görüntüleri

### ### Telefon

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

### ### Masaüstü

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## İndirmek

> **İndirmeden önce sürümü kontrol edin.** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [Lisanslar](./LICENSING.md)

[En son sürümü](https://github.com/yekz/dsh-pocket-app/releases/latest) açın ve Assets bölümünden aşağıdaki tabloya göre platformunuza uygun kurulum dosyasını seçin.

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

En son sürümde platformunuz için kurulum dosyası yoksa [GitHub Sürümleri](https://github.com/yekz/dsh-pocket-app/releases) sayfasında dosyayı içeren en yeni sürümü bulun. Güncellemeler Tauri güncelleyicisi tarafından doğrulanır.

## ## İlk çalıştırma

1. Bilgisayarınızda DSH ayarlarında Telefon erişimini açın. Sayfada LAN adresi ve QR kodu gösterilir.
2. Telefonu aynı WiFi'ye bağlayın. Uygulamada Bilgisayar ekle'ye dokunun ve kodu tarayın.
3. Hat ve şifre birlikte kaydedilir. Makine adres defterinde görünür. LAN'a ulaşılamadığında istemci Tailcat'e veya röleye geri döner.

## ## Üç dürüst cevap

**Web sayfası çalışıyor. Neden bir uygulama geliştirmelisiniz?** Çalışır, ancak her genel ağ ziyaretinin tam sayfa yükleme maliyeti vardır. Makineleri değiştirmek, başka bir tam gezinme anlamına gelir ve adres defteri, oturumlar ve hatların tümü yeniden yüklenir. Yerel kabuk, oturum sayfasını, çekmeceyi ve ayarları yerel Görünümlerle değiştirir. Makineleri değiştirmek artık yalnızca aktarma hedefini değiştiriyor ve verileri yeniden yüklüyor.

**Neden iOS sürümü yok?** Yazar Android kullanıyor. Derleme betiği hala oradadır ('npm run ios') ancak sürüm akışına hiçbir zaman girmemiştir. Gerçek bir cihazda test edebiliyorsanız PR'leri memnuniyetle karşılarız.

**Neden her platform için tek bir kod tabanı olmasın?** Önce bunu denedik. Kabuk ve sayfa bir WebView ana iş parçacığını paylaştı ve birbirini yavaşlattı. Android yerel Kotlin'e taşındı. Masaüstü web kabuğunu tuttu. Her iki taraf da aynı Rust iş fonksiyonlarını çağırıyor.

## ## İlgili depolar

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## Gelişim

Node 22 veya daha yeni bir sürüme ve Rust araç zincirine ihtiyacınız var. Android'in ayrıca JDK 17, Android SDK ve NDK'ya ihtiyacı vardır. Mühendislik sözleşmesi [AGENTS.md](AGENTS.md) adresindedir.

```sh
CD uygulaması
npm kurulumu
npm run dev # yalnızca ön uç (vite)
npm masaüstü # masaüstü uygulamasını geliştirme modunda çalıştır (tauri dev)
npm run mac # macOS .app (yalnızca Mac'te derleyin)
npm run win # Windows NSIS (yalnızca Windows'ta derlenir)
npm android'i çalıştır # Android APK (aarch64)
```

Doğrulayın ve yayınlayın:

```sh
cd uygulaması && npm çalıştırma derlemesi
cd uygulaması/src-tauri && kargo testi --lib
```

> Üç 'dışa aktarma' satırını ayrı ayrı yazın. Bir satırda, "$ANDROID_HOME" atamadan önce genişliyor, "NDK_HOME" "/ndk/..." oluyor ve Tauri geçersiz bir Android NDK bildiriyor. macOS ve Android yapıları paralel olarak çalışamaz. [Yayın akışına](docs/部署/发版流程.md) bakın.

## ## Katkıda Bulunmak

Önce mevcut sorunları kontrol edin. Neyi değiştirmeyi planladığınızı açıklayan yeni bir konu açın. Düzenlemeden önce, [AGENTS.md](AGENTS.md) §7'deki üç kapıyı geçin. Düzenlemeden sonra 'npm run build' ve 'cargo test --lib' komutunu çalıştırın. Yerel görünüm değişiklikleri için, kural 21'in gerektirdiği şekilde bir öykünücüde ana yolu yürüyün.

## ## Güvenlik

- - Adresler ve şifreler, uygulama yapılandırma dizinindeki "servers.json" dosyasında "0600" moduyla (yalnızca geçerli kullanıcı) bulunur.
- - Problar yalnızca hattın ulaşılabilirliğini kontrol eder. Şifreleri doğrulamazlar: Yanlış bir şifre, sahte bir çevrimdışı anahtar yerine oturum açma sayfasını gösterir.
- - Parola bağlanıldığında `?token=` dizinine girer ve sunucu bunu bir çereze dönüştürür. Şifreyi adres defterinde boş bırakın ve isterseniz sayfaya yazın.
- - Önbelleğin temizlenmesi yalnızca telefondaki yerel kopyaları kaldırır. Bilgisayardaki dosyalara veya oturumlara asla dokunmaz.

Güvenlik denetimleri [belgeler/安全/](belgeler/安全/) konumundadır.

## ## Yardım alma

[GitHub Sorunları](https://github.com/yekz/dsh-pocket-app/issues) ile ilgili bir sayı açın. Çoğaltma adımlarını, telefon modelini ve Android sürümünü ekleyin. Yerel kabuk sorunları için şu günlüğü ekleyin:

```sh
adb kabuk kedi /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## Lisans

[MITNC-1.0](./LICENSE). Üçüncü taraf materyalleri kendi lisanslarına tabidir. [↗](./THIRD_PARTY_NOTICES.md)
