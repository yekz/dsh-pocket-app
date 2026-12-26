<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · Deutsch · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> Eine native Neuerstellung des gesamten DSH-Sitzungsablaufs, wobei jede Toolkarte neu gezeichnet wird. Fortschritt für jede laufende Sitzung und die aktuelle, alles auf einen Blick.

## ## Inhalt

- - [Designprinzipien](#design-prinzipien) · [Screenshots](#screenshots) · [Herunterladen](#download) · [Erster Durchlauf](#erster Durchlauf)
- - [Verwandte Repositories](#related-repositories) · [Entwicklung](#development) · [Sicherheit](#security) · [Hilfe erhalten](#getting-help)

## ## Designprinzipien

### ### Bringen Sie den gesamten DSH-Ablauf in nativen Code, nicht in einen Wrapper

Wir haben den kompletten DSH-Sitzungsablauf neu aufgebaut. Jede Werkzeugkarte wird als native Ansicht gezeichnet: Datei-Lese- und Schreibvorgänge, Suche, Shell-Befehle, Fragen, Aufgabenbäume, MCP-Aufrufe, Diff-Hervorhebungen, Code-Hervorhebungen, ANSI-Ausgabe und Bildkarten. Vom ersten gestreamten Token bis zum letzten Tool-Ergebnis wird alles nativ gerendert. Auf dem Telefon wird eine native Shell ausgeführt: Der Sitzungsablauf und die Toolkarten werden von Kotlin Views ohne WebView gezeichnet.

### ### Fortschritte, die Sie auf einen Blick ablesen können

Jede laufende Sitzung zeigt ihren Gesamtfortschritt in der Übersicht und Schublade an. Innerhalb der aktuellen Sitzung werden Aufgabenlisten, Subagentenbäume, Ziele und Teamaufgaben nebeneinander angezeigt, wobei die Zusammenfassungsleiste und die untere Überlagerung jeweils einen anderen Detaillierungsgrad anzeigen. Sie müssen nicht durchtippen oder auf eine Aktualisierung warten. Der Fortschritt kommt zu Ihnen.

### ### Weitere Highlights

- - **Geteilter Bildschirm und Sitzungsübersicht.** Auf dem Desktop erhält jeder Computer ein natives untergeordnetes Fenster, das Sie ziehen und in der Größe ändern können. Mit einem Klick wird jede laufende Sitzung als automatisches Raster angezeigt.
- - **Adressbuch für mehrere Maschinen.** Jede Maschine verwaltet bis zu drei Leitungen: LAN, Relay und Tailcat, jede mit eigenem Passwort und eigener Latenz. LAN steht an erster Stelle und der Client schaltet automatisch zurück, wenn Sie nach Hause kommen.
- - **Native Android-Shell.** Die obere Leiste, die Schublade, die Einstellungen und die Chat-Seite sind Kotlin-Ansichten. Fünf Benachrichtigungstypen verfügen über separate Schalter und Kanäle, auch auf dem Sperrbildschirm.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## Screenshots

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

## ## Herunterladen

> **Bitte vor dem Download die Version prüfen.** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [Lizenzen](./LICENSING.md)

Öffnen Sie die [neueste Version](https://github.com/yekz/dsh-pocket-app/releases/latest) und wählen Sie unter Assets das unten aufgeführte Installationspaket für Ihre Plattform aus.

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

Fehlt Ihr Installationspaket in der neuesten Version, suchen Sie unter [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases) nach der jüngsten Version, die es enthält. Updates werden vom Tauri-Updater überprüft.

## ## Erster Lauf

1. Öffnen Sie auf Ihrem Computer den Telefonzugriff in den DSH-Einstellungen. Auf der Seite werden die LAN-Adresse und ein QR-Code angezeigt.
2. Verbinden Sie das Telefon mit demselben WLAN. Tippen Sie in der App auf Computer hinzufügen und scannen Sie den Code.
3. Zeile und Passwort werden gemeinsam gespeichert. Das Gerät erscheint im Adressbuch. Der Client greift auf Tailcat oder Relay zurück, wenn das LAN nicht erreichbar ist.

## ## Drei ehrliche Antworten

**Die Webseite funktioniert. Warum eine App erstellen?** Es funktioniert, aber jeder Besuch im öffentlichen Netzwerk kostet das Laden einer ganzen Seite. Das Wechseln des Computers bedeutet eine weitere vollständige Navigation und das Adressbuch, die Sitzungen und die Leitungen werden alle neu geladen. Die native Shell ersetzt die Sitzungsseite, Schublade und Einstellungen durch native Ansichten. Beim Maschinenwechsel wird jetzt nur noch das Weiterleitungsziel geändert und die Daten neu geladen.

**Warum gibt es keinen iOS-Build?** Der Autor verwendet Android. Das Build-Skript ist immer noch vorhanden („npm run ios“), ist aber nie in den Release-Flow eingetreten. PRs sind willkommen, wenn Sie es auf einem echten Gerät testen können.

**Warum nicht eine Codebasis für jede Plattform?** Das haben wir zuerst versucht. Die Shell und die Seite teilten sich einen WebView-Hauptthread und verlangsamten sich gegenseitig. Android ist auf natives Kotlin umgestiegen. Desktop behielt die Web-Shell. Beide Seiten rufen die gleichen Rust-Geschäftsfunktionen auf.

## ## Verwandte Repositorys

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## Entwicklung

Sie benötigen Node 22 oder neuer und die Rust-Toolchain. Android benötigt außerdem JDK 17, Android SDK und NDK. Der Ingenieurvertrag befindet sich in [AGENTS.md](AGENTS.md).

```sh
CD-App
npm installieren
npm run dev # nur Frontend (vite)
npm führt Desktop # Desktop-App im Dev-Modus aus (Tauri Dev)
npm run mac # macOS .app (nur auf einem Mac erstellen)
npm run win # Windows NSIS (nur unter Windows erstellen)
npm run android # Android APK (aarch64)
```

Überprüfen und freigeben:

```sh
cd app && npm run build
cd app/src-tauri && cargo test --lib
```

> Schreiben Sie die drei „Export“-Zeilen separat. In einer Zeile wird „$ANDROID_HOME“ vor der Zuweisung erweitert, „NDK_HOME“ wird zu „/ndk/...“ und Tauri meldet ein ungültiges Android NDK. macOS- und Android-Builds können nicht parallel ausgeführt werden. Siehe den [Release-Flow](docs/部署/发版流程.md).

## ## Mitwirken

Überprüfen Sie zunächst bestehende Probleme. Öffnen Sie eine neue Ausgabe und beschreiben Sie, was Sie ändern möchten. Übergeben Sie vor der Bearbeitung die drei Tore in [AGENTS.md](AGENTS.md) §7. Führen Sie nach der Bearbeitung „npm run build“ und „cargo test --lib“ aus. Gehen Sie für native Ansichtsänderungen den Hauptpfad in einem Emulator gemäß Regel 21.

## ## Sicherheit

- - Adressen und Passwörter befinden sich in „servers.json“ im App-Konfigurationsverzeichnis mit dem Modus „0600“ (nur aktueller Benutzer).
- - Sonden prüfen nur die Erreichbarkeit der Leitung. Sie validieren keine Passwörter: Bei einem falschen Passwort wird die Anmeldeseite anstelle eines falschen Offline-Schalters angezeigt.
- - Das Passwort geht bei der Verbindung in „?token=“ und der Server wandelt es in ein Cookie um. Lassen Sie das Passwort im Adressbuch leer und geben Sie es bei Bedarf auf der Seite ein.
- - Durch das Leeren des Caches werden nur lokale Kopien auf dem Telefon entfernt. Es berührt niemals Dateien oder Sitzungen auf dem Computer.

Sicherheitsüberprüfungen finden Sie in [docs/安全/](docs/安全/).

## ## Hilfe bekommen

Öffnen Sie ein Problem auf [GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues). Geben Sie Reproduktionsschritte, Telefonmodell und Android-Version an. Fügen Sie bei Problemen mit der nativen Shell dieses Protokoll hinzu:

```sh
ADB-Shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## Lizenz

[MITNC-1.0](./LICENSE). Für Inhalte Dritter gelten deren eigene Lizenzen. [↗](./THIRD_PARTY_NOTICES.md)
