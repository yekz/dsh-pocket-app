<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · Bahasa Indonesia · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> Pembuatan ulang asli alur sesi DSH penuh, dengan setiap kartu alat digambar ulang. Kemajuan untuk setiap sesi lari dan sesi saat ini, semuanya dalam sekejap.

## ## Isi

- - [Prinsip-prinsip desain](#prinsip-desain) · [Tangkapan layar](#tangkapan layar) · [Unduh](#unduhan) · [Dijalankan pertama kali](#dijalankan pertama)
- - [Repositori terkait](#repositori terkait) · [Pengembangan](#pengembangan) · [Keamanan](#keamanan) · [Mendapatkan bantuan](#mendapatkan-bantuan)

## ## Prinsip desain

### ### Bawa seluruh aliran DSH ke dalam kode asli, bukan pembungkus

Kami membangun kembali alur sesi DSH yang lengkap. Setiap kartu alat digambar sebagai Tampilan asli: pembacaan dan penulisan file, pencarian, perintah shell, pertanyaan, pohon tugas, panggilan MCP, sorotan berbeda, sorotan kode, keluaran ANSI, dan kartu gambar. Dari token streaming pertama hingga hasil alat terakhir, semuanya ditampilkan secara asli. Ponsel ini menjalankan shell asli: alur sesi dan kartu alat digambar oleh Tampilan Kotlin, tanpa WebView.

### ### Kemajuan yang dapat Anda baca sekilas

Setiap sesi lari menunjukkan kemajuan keseluruhannya di ikhtisar dan panel samping. Di dalam sesi saat ini, daftar tugas, pohon subagen, sasaran, dan tugas tim muncul berdampingan, dengan bilah ringkasan dan hamparan bawah masing-masing memperlihatkan tingkat detail yang berbeda. Anda tidak perlu menelusuri atau menunggu penyegaran. Kemajuan datang kepada Anda.

### ### Sorotan lainnya

- - **Ikhtisar layar terpisah dan sesi.** Di desktop, setiap mesin mendapatkan jendela turunan asli yang dapat Anda tarik dan ubah ukurannya. Satu klik menampilkan setiap sesi lari sebagai kisi otomatis.
- - **Buku alamat multi-mesin.** Setiap mesin menyimpan hingga tiga jalur: LAN, relay, dan Tailcat, masing-masing dengan kata sandi dan latensinya sendiri. LAN diutamakan, dan klien beralih kembali secara otomatis saat Anda tiba di rumah.
- - **Shell Android asli.** Bilah atas, panel samping, setelan, dan halaman chat adalah Tampilan Kotlin. Lima jenis notifikasi memiliki sakelar dan saluran terpisah, termasuk di layar kunci.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## Tangkapan layar

### ### Telepon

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

### ### Desktop

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## Unduh

> **Periksa versi sebelum mengunduh.** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [Lisensi](./LICENSING.md)

Buka [rilis terbaru](https://github.com/yekz/dsh-pocket-app/releases/latest), lalu pilih penginstal untuk platform Anda di bagian Assets sesuai tabel di bawah.

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

Jika penginstal untuk platform Anda tidak tersedia di rilis terbaru, cari rilis paling baru yang menyertakannya di [Rilis GitHub](https://github.com/yekz/dsh-pocket-app/releases). Pembaruan diverifikasi oleh pembaru Tauri.

## ## Jalankan pertama

1. Di komputer Anda, buka Akses telepon di pengaturan DSH. Halaman tersebut menunjukkan alamat LAN dan kode QR.
2. Hubungkan ponsel ke WiFi yang sama. Ketuk Tambahkan komputer di aplikasi dan pindai kodenya.
3. Jalur dan kata sandi disimpan bersama. Mesin muncul di buku alamat. Klien kembali ke Tailcat atau menyampaikan ketika LAN tidak dapat dijangkau.

## ## Tiga jawaban jujur

**Halaman web berfungsi. Mengapa membuat aplikasi?** Ini berfungsi, namun setiap kunjungan jaringan publik memerlukan biaya pemuatan satu halaman penuh. Beralih mesin berarti navigasi penuh lainnya, dan buku alamat, sesi, dan jalur semuanya dimuat ulang. Shell asli menggantikan halaman sesi, laci, dan pengaturan dengan Tampilan asli. Perpindahan mesin sekarang hanya mengubah target relai dan memuat ulang data.

**Kenapa tidak ada build iOS?** Penulis menggunakan Android. Skrip build masih ada (`npm run ios`) tetapi tidak pernah memasuki alur rilis. PR dipersilakan jika Anda dapat mengujinya di perangkat nyata.

**Mengapa tidak satu basis kode untuk setiap platform?** Kami mencobanya terlebih dahulu. Shell dan halaman berbagi satu thread utama WebView dan memperlambat satu sama lain. Android dipindahkan ke Kotlin asli. Desktop menyimpan shell web. Kedua belah pihak menyebut fungsi bisnis Rust yang sama.

## ## Repositori terkait

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## Perkembangan

Anda memerlukan Node 22 atau lebih baru dan toolchain Rust. Android juga membutuhkan JDK 17, Android SDK, dan NDK. Kontrak tekniknya ada di [AGENTS.md](AGENTS.md).

```sh
aplikasi cd
instalasi npm
npm jalankan dev # frontend saja (vite)
npm menjalankan desktop # aplikasi desktop dalam mode dev (tauri dev)
npm run mac # macOS .app (hanya dibuat di Mac)
npm run win # Windows NSIS (hanya dibuat di Windows)
npm menjalankan Android # APK Android (aarch64)
```

Verifikasi dan rilis:

```sh
aplikasi cd && npm jalankan build
cd app/src-tauri && tes kargo --lib
```

> Tulis tiga baris `ekspor` secara terpisah. Pada satu baris, `$ANDROID_HOME` diperluas sebelum penetapan, `NDK_HOME` menjadi `/ndk/...`, dan Tauri melaporkan Android NDK yang tidak valid. Versi macOS dan Android tidak dapat berjalan secara paralel. Lihat [alur rilis](docs/部署/发版流程.md).

## ## Berkontribusi

Periksa masalah yang ada terlebih dahulu. Buka terbitan baru yang menjelaskan apa yang ingin Anda ubah. Sebelum mengedit, lewati tiga gerbang di [AGENTS.md](AGENTS.md) §7. Setelah mengedit, jalankan `npm run build` dan `cargo test --lib`. Untuk perubahan tampilan asli, jalankan jalur utama di emulator seperti yang diwajibkan oleh aturan 21.

## ## Keamanan

- - Alamat dan kata sandi ada di `servers.json` di direktori konfigurasi aplikasi dengan mode `0600` (khusus pengguna saat ini).
- - Probe hanya memeriksa jangkauan jalur. Mereka tidak memvalidasi kata sandi: kata sandi yang salah menampilkan halaman login alih-alih tombol offline palsu.
- - Kata sandi masuk ke `?token=` saat terhubung, dan server mengubahnya menjadi cookie. Biarkan kata sandi kosong di buku alamat dan ketikkan di halaman tersebut jika Anda mau.
- - Menghapus cache hanya menghapus salinan lokal di ponsel. Itu tidak pernah menyentuh file atau sesi di komputer.

Audit keamanan ada di [docs/安全/](docs/安全/).

## ## Mendapatkan bantuan

Buka terbitan di [Masalah GitHub](https://github.com/yekz/dsh-pocket-app/issues). Sertakan langkah-langkah reproduksi, model ponsel, dan versi Android. Untuk masalah shell asli, tambahkan log ini:

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## Lisensi

[MITNC-1.0](./LICENSE). Materi pihak ketiga tetap menggunakan lisensi aslinya. [↗](./THIRD_PARTY_NOTICES.md)
