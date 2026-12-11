<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle" style="vertical-align: middle; margin-right: 12px;">DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · 日本語 · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket：スマートフォンのセッションと Agent 進捗" width="100%">
</p>

> DSH の完全なセッションフローをネイティブで再構築し、すべてのツールカードを描き直しました。実行中のセッションと現在のセッションの進捗をひと目で確認できます。

## 目次

- [設計思想](#設計思想) · [スクリーンショット](#スクリーンショット) · [ダウンロード](#ダウンロード) · [初回使用](#初回使用)
- [関連リポジトリ](#関連リポジトリ) · [開発](#開発) · [セキュリティ](#セキュリティ) · [困ったとき](#困ったとき)

## 設計思想

### DSH 全体をネイティブに移す。ラッパーではない

DSH の完全なセッションフローを作り直しました。ファイル読み書き、検索、シェルコマンド、質問、タスクツリー、MCP 呼び出し、diff ハイライト、コードハイライト、ANSI 出力、画像カードなど、すべてのツールカードをネイティブ View で描画します。ストリーミングの最初のトークンから最後のツール結果まで、すべてネイティブで表示します。スマートフォンではネイティブシェルが動作し、セッションフローとツールカードは Kotlin View が描画します。WebView は使いません。

### 進捗をひと目で読む

実行中の各セッションは、概要画面とドロワーに全体の進捗を表示します。現在のセッション内では、タスクリスト、サブエージェントツリー、目標、チームタスクを並べて表示します。概要バーと下部オーバーレイが、それぞれ異なる詳細度で進捗を示します。タップして開いたり、更新を待ったりする必要はありません。進捗がこちらに届きます。

### その他の特徴

- **分割画面とセッション概要。** デスクトップでは、各マシンがドラッグとリサイズができるネイティブ子ウィンドウになります。ワンクリックですべての実行中セッションを自動グリッドに並べます。
- **複数マシンのアドレス帳。** 各マシンは最大 3 本の回線を持ちます。内网、リレー、Tailcat です。それぞれにパスワードとレイテンシがあります。内网を優先し、帰宅すると自動で切り戻ります。
- **Android ネイティブシェル。** トップバー、ドロワー、設定、チャットページは Kotlin View です。5 種類の通知に個別のスイッチとチャンネルがあり、ロック画面にも表示できます。
- **ネイティブモードとウェブモードをワンクリックで切替。** 同じセッションをネイティブ View とウェブページの間で切替えます。ツールカードと進捗はネイティブで、完全なページと拡張機能はウェブで見ます。
- **ユーザーデータは一切収集しません。** 本 App にはトラッキング、解析、テレメトリがありません。セッション、アドレス帳、アクセスパスワードはスマートフォンとコンピューター内だけに保存されます。リモートアクセスは設定した LAN、自分で用意したリレー、Tailcat ダイレクト接続だけを通ります。
- **多台のコンピューターを一か所で管理。** アドレス帳には任意の数のコンピューターを追加できます。各コンピューターは回線、アクセスパスワード、ワークスペース一覧を個別に保持します。切り替え時に再スキャンは不要です。セッション、進捗、ファイルの入口も一緒に切り替わります。

## スクリーンショット

### スマートフォン

<table>
<tr>
<td><img src="docs/assets/screenshots/mobile-task-tree.webp" alt="タスクツリー" width="180"><br>タスクツリーと目標の進捗</td>
<td><img src="docs/assets/screenshots/mobile-code-diff.jpg" alt="コード diff" width="180"><br>コード diff ハイライト</td>
<td><img src="docs/assets/screenshots/mobile-credits-status.jpg" alt="クレジットと割り当て" width="180"><br>OpenCode 割り当てとクレジット</td>
<td><img src="docs/assets/screenshots/mobile-web-mode.jpg" alt="ウェブモードのセッション" width="180"><br>ウェブモード</td>
</tr>
<tr>
<td><img src="docs/assets/screenshots/mobile-diff.webp" alt="diff" width="180"><br>ファイル diff と成果物</td>
<td><img src="docs/assets/screenshots/mobile-web-design.jpg" alt="ウェブモードの複数マシン設計台" width="180"><br>ウェブモード設計台</td>
<td><img src="docs/assets/screenshots/mobile-web-diff.jpg" alt="ウェブモードの git diff" width="180"><br>ウェブモード diff</td>
<td><img src="docs/assets/screenshots/mobile-workspaces.webp" alt="ワークスペース" width="180"><br>ワークスペースドロワーとマシン切替</td>
</tr>
</table>

### デスクトップ

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="分割画面" width="100%"><br>ワンクリックでマシン間を分割</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="概要" width="100%"><br>セッション概要とワークスペース一覧</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="セッション" width="100%"><br>セッションページとツール実行</td>
</tr>
</table>

## ダウンロード

デスクトップ用パッケージは、作られたマシン上でビルドします。お使いのプラットフォームのパッケージは、それぞれのリリースから入手してください。

| プラットフォーム | バージョン | パッケージ |
| --- | --- | --- |
| Android (arm64) | 4.0.7 | [dsh-pocket-android-arm64.apk](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-android-arm64.apk) |
| macOS (Apple Silicon) | 4.0.7 | [dsh-pocket-macos-arm64.dmg](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-macos-arm64.dmg) |
| Windows (x64) | 4.0.7 | [dsh-pocket-windows-x64-setup.exe](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-windows-x64-setup.exe) |

すべてのリリースは [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases) にあります。更新は Tauri updater が検証します。

## 初回使用

1. コンピューターで DSH 設定の「スマホアクセス」を開きます。ページに内网アドレスと QR コードが表示されます。
2. スマートフォンを同じ WiFi に接続します。アプリで「电脑を追加」をタップし、QR をスキャンします。
3. 回線とパスワードは一緒に保存されます。マシンがアドレス帳に表示されます。内网が使えない場合、クライアントは Tailcat かリレーに切り替わります。

## 3 つの率直な答え

**Web ページが動くのに、なぜアプリを作るのですか。** 動きますが、公网へのアクセスは毎回フルページ読み込みになります。マシンを切り替えるたびにもう一度ナビゲーションが走り、アドレス帳、セッション、回線がすべて再読み込みされます。ネイティブシェルはセッションページ、ドロワー、設定をネイティブ View に置き換えます。マシン切替はリレー先の変更とデータ再読み込みだけになりました。

**なぜ iOS ビルドがないのですか。** 作者が Android を使っています。ビルドスクリプトは残っていますが（npm run ios）、リリースフローには入っていません。実機でテストできる方からの PR を歓迎します。

**なぜ全プラットフォームを単一コードベースにしないのですか。** 最初は試しました。シェルとページが同じ WebView メインスレッドを共有し、互いに遅くなりました。Android は Kotlin ネイティブに移行し、デスクトップは Web シェルを残しました。両方とも同じ Rust の業務関数を呼びます。

## 関連リポジトリ

| リポジトリ | 担当 |
| --- | --- |
| dsh-pocket-app（本リポジトリ） | デスクトップ Tauri シェルと Android ネイティブシェル。セッションページ、複数マシンのアドレス帳、内网優先と自動切り戻り、ワークスペースドロワー、通知 |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH ホストプラグイン。スマホアクセス設定ページ、ローカルプロキシ、パスワードとレート制限、内网と公网の入口 |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | 自建リレー。公网転送、登録認証、nginx と systemd の配備スクリプト |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | クレジットとスタイルのプラグイン。コネクタ残高とクレジット、サイドバーカプセル、スタイル調整 |

## 開発

Node 22 以上と Rust ツールチェーンが必要です。Android には JDK 17、Android SDK、NDK も必要です。工学契約は [AGENTS.md](AGENTS.md) にあります。

```sh
cd app
npm install
npm run dev            # フロントエンドのみ（vite）
npm run desktop        # 開発モードのデスクトップアプリ（tauri dev）
npm run mac            # macOS .app（Mac 上のみ）
npm run win            # Windows NSIS（Windows 上のみ）
npm run android        # Android APK（aarch64）
```

検証とリリース:

```sh
cd app && npm run build
cd app/src-tauri && cargo test --lib
node --test test/guards/i18n*.test.js
```

> 3 行の export は分けて書いてください。1 行に書くと $ANDROID_HOME が代入前に展開され、NDK_HOME が /ndk/... になり、Tauri が Android NDK の不正を報告します。macOS と Android のビルドは並行できません。[リリースフロー](docs/部署/发版流程.md) を参照してください。

## コントリビューション

まず既存の Issue を確認してください。変更内容を書いた新しい Issue を開いてください。編集前に [AGENTS.md](AGENTS.md) §7 の 3 つのゲートを通してください。編集後は npm run build と cargo test --lib を実行します。ネイティブ View の変更では、ルール 21 に従ってエミュレーターで主要パスを確認してください。

## セキュリティ

- アドレスとパスワードはアプリ設定ディレクトリの servers.json にモード 0600 で保存されます（現在のユーザーのみ）。
- プローブは回線の到達性だけを確認します。パスワードは検証しません。誤ったパスワードでは、偽のオフライン切替ではなくログインページが表示されます。
- 接続時にパスワードは ?token= に入り、サーバーが Cookie に変換します。アドレス帳ではパスワードを空にして、ページで入力することもできます。
- キャッシュのクリアはスマートフォン上のローカルコピーのみを削除します。コンピューター上のファイルやセッションには触れません。

セキュリティ監査は [docs/安全/](docs/安全/) にあります。

## 困ったとき

[GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues) に Issue を開いてください。再現手順、スマートフォン機種、Android バージョンを書いてください。ネイティブシェルの問題では、次のログも追加してください。

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ライセンス

[GPL-2.0](LICENSE).
