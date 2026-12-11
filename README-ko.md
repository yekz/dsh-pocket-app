<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle" style="vertical-align: middle; margin-right: 12px;">DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · 한국어 · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket：휴대폰 세션과 Agent 진행 상황" width="100%">
</p>

> DSH의 전체 세션 흐름을 네이티브로 재구성하고 모든 도구 카드를 다시 그렸습니다. 실행 중인 세션과 현재 세션의 진행 상황을 한눈에 확인할 수 있습니다.

## 목차

- [설계 원칙](#설계-원칙) · [스크린샷](#스크린샷) · [다운로드](#다운로드) · [첫 실행](#첫-실행)
- [관련 저장소](#관련-저장소) · [개발](#개발) · [보안](#보안) · [문제 해결](#문제-해결)

## 설계 원칙

### DSH 전체를 네이티브 코드로 옮기기. 래퍼가 아닙니다

DSH의 완전한 세션 흐름을 다시 만들었습니다. 파일 읽기와 쓰기, 검색, 셸 명령, 질문, 작업 트리, MCP 호출, diff 하이라이트, 코드 하이라이트, ANSI 출력, 이미지 카드 등 모든 도구 카드를 네이티브 View로 그립니다. 스트리밍의 첫 토큰부터 마지막 도구 결과까지 모두 네이티브로 표시합니다. 휴대폰에서는 네이티브 셸이 동작하며 세션 흐름과 도구 카드를 Kotlin View가 그립니다. WebView는 사용하지 않습니다.

### 진행 상황을 한눈에 읽기

실행 중인 각 세션은 개요 화면과 서랍에 전체 진행 상황을 표시합니다. 현재 세션 안에서는 작업 목록, 하위 에이전트 트리, 목표, 팀 작업이 나란히 표시됩니다. 요약 막대와 하단 오버레이가 서로 다른 상세 수준으로 진행 상황을 보여줍니다. 눌러서 열거나 새로고침을 기다릴 필요가 없습니다. 진행 상황이 사용자에게 찾아옵니다.

### 그 밖의 특징

- **분할 화면과 세션 개요.** 데스크톱에서 각 컴퓨터는 끌어서 크기를 조절할 수 있는 네이티브 자식 창입니다. 한 번의 클릭으로 모든 실행 중 세션을 자동 그리드에 배치합니다.
- **여러 컴퓨터 주소록.** 각 컴퓨터는 최대 3개 회선을 가집니다. 내부망, 릴레이, Tailcat입니다. 각각 암호와 지연 시간이 있습니다. 내부망을 우선하며 집에 돌아오면 자동으로 되돌아갑니다.
- **Android 네이티브 셸.** 상단 막대, 서랍, 설정, 채팅 페이지는 Kotlin View입니다. 다섯 가지 알림 유형에 각각 스위치와 채널이 있으며 잠금 화면에도 표시할 수 있습니다.
- **네이티브 모드와 웹 모드 원클릭 전환.** 같은 세션을 네이티브 뷰와 웹 페이지 사이에서 전환합니다. 도구 카드와 진행 상황은 네이티브에서, 전체 페이지와 확장 기능은 웹에서 봅니다.
- **사용자 데이터를 전혀 수집하지 않습니다.** 이 앱에는 추적, 분석, 텔레메트리가 없습니다. 세션, 주소록, 액세스 비밀번호는 휴대폰과 컴퓨터에만 저장됩니다. 원격 액세스는 설정한 LAN, 직접 구축한 릴레이, Tailcat 직접 연결만 사용합니다.
- **여러 컴퓨터를 한 곳에서 관리.** 주소록에 원하는 수만큼 컴퓨터를 추가할 수 있습니다. 각 컴퓨터는 회선, 액세스 비밀번호, 작업 공간 목록을 따로 보관합니다. 컴퓨터를 바꿀 때 다시 스캔할 필요가 없습니다. 세션, 진행 상황, 파일 진입점도 함께 전환됩니다.

## 스크린샷

### 휴대폰

<table>
<tr>
<td><img src="docs/assets/screenshots/mobile-task-tree.webp" alt="작업 트리" width="180"><br>작업 트리와 목표 진행</td>
<td><img src="docs/assets/screenshots/mobile-code-diff.jpg" alt="코드 diff" width="180"><br>코드 diff 강조</td>
<td><img src="docs/assets/screenshots/mobile-credits-status.jpg" alt="크레딧과 할당량" width="180"><br>OpenCode 할당량과 크레딧</td>
<td><img src="docs/assets/screenshots/mobile-web-mode.jpg" alt="웹 모드 세션 흐름" width="180"><br>웹 모드</td>
</tr>
<tr>
<td><img src="docs/assets/screenshots/mobile-diff.webp" alt="diff" width="180"><br>파일 diff와 산출물</td>
<td><img src="docs/assets/screenshots/mobile-web-design.jpg" alt="웹 모드 다중 컴퓨터 디자인 보드" width="180"><br>웹 모드 디자인 보드</td>
<td><img src="docs/assets/screenshots/mobile-web-diff.jpg" alt="웹 모드 git diff" width="180"><br>웹 모드 diff</td>
<td><img src="docs/assets/screenshots/mobile-workspaces.webp" alt="작업 공간" width="180"><br>작업 공간 서랍과 컴퓨터 전환</td>
</tr>
</table>

### 데스크톱

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="분할 화면" width="100%"><br>한 번의 클릭으로 컴퓨터 간 분할</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="개요" width="100%"><br>세션 개요와 작업 공간 목록</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="세션" width="100%"><br>세션 페이지와 도구 실행</td>
</tr>
</table>

## 다운로드

데스크톱 패키지는 이를 만든 컴퓨터에서 빌드합니다. 사용하는 플랫폼의 패키지는 각 릴리스에서 받으세요.

| 플랫폼 | 버전 | 패키지 |
| --- | --- | --- |
| Android (arm64) | 4.0.7 | [dsh-pocket-android-arm64.apk](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-android-arm64.apk) |
| macOS (Apple Silicon) | 4.0.7 | [dsh-pocket-macos-arm64.dmg](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-macos-arm64.dmg) |
| Windows (x64) | 4.0.7 | [dsh-pocket-windows-x64-setup.exe](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-windows-x64-setup.exe) |

모든 릴리스는 [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases)에 있습니다. 업데이트는 Tauri updater가 검증합니다.

## 첫 실행

1. 컴퓨터에서 DSH 설정의 휴대폰 접근을 엽니다. 페이지에 내부망 주소와 QR 코드가 표시됩니다.
2. 휴대폰을 같은 WiFi에 연결합니다. 앱에서 컴퓨터 추가를 누르고 QR을 스캔합니다.
3. 회선과 암호가 함께 저장됩니다. 컴퓨터가 주소록에 표시됩니다. 내부망에 연결할 수 없으면 클라이언트가 Tailcat이나 릴레이로 전환합니다.

## 솔직한 세 가지 답

**웹 페이지가 동작하는데 왜 앱을 만드나요.** 동작하지만 외부망 접근 때마다 전체 페이지를 불러옵니다. 컴퓨터를 바꿀 때마다 다시 탐색이 일어나고 주소록, 세션, 회선이 모두 다시 로드됩니다. 네이티브 셸은 세션 페이지, 서랍, 설정을 네이티브 View로 바꿨습니다. 컴퓨터 전환은 이제 릴레이 대상 변경과 데이터 다시 읽기뿐입니다.

**왜 iOS 빌드가 없나요.** 작성자는 Android를 사용합니다. 빌드 스크립트는 남아 있지만 릴리스 흐름에는 들어가지 않았습니다. 실기기에서 테스트할 수 있다면 PR을 환영합니다.

**왜 모든 플랫폼을 단일 코드베이스로 만들지 않나요.** 처음에 시도했습니다. 셸과 페이지가 같은 WebView 메인 스레드를 공유해 서로를 느리게 했습니다. Android는 Kotlin 네이티브로 옮겼고 데스크톱은 웹 셸을 유지했습니다. 양쪽 모두 같은 Rust 비즈니스 함수를 호출합니다.

## 관련 저장소

| 저장소 | 담당 |
| --- | --- |
| dsh-pocket-app（이 저장소） | 데스크톱 Tauri 셸과 Android 네이티브 셸. 세션 페이지, 여러 컴퓨터 주소록, 내부망 우선과 자동 복귀, 작업 공간 서랍, 알림 |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH 호스트 플러그인. 휴대폰 접근 설정 페이지, 로컬 프록시, 암호와 속도 제한, 내부망과 외부망 진입점 |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | 자체 호스팅 릴레이. 외부망 전달, 등록 인증, nginx 및 systemd 배포 스크립트 |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | 크레딧과 스타일 플러그인. 커넥터 잔액과 크레딧, 사이드바 캡슐, 스타일 조정 |

## 개발

Node 22 이상과 Rust 툴체인이 필요합니다. Android에는 JDK 17, Android SDK, NDK도 필요합니다. 공학 계약은 [AGENTS.md](AGENTS.md)에 있습니다.

```sh
cd app
npm install
npm run dev            # 프론트엔드만 (vite)
npm run desktop        # 개발 모드 데스크톱 앱 (tauri dev)
npm run mac            # macOS .app (Mac에서만)
npm run win            # Windows NSIS (Windows에서만)
npm run android        # Android APK (aarch64)
```

검증과 릴리스:

```sh
cd app && npm run build
cd app/src-tauri && cargo test --lib
node --test test/guards/i18n*.test.js
```

> export 세 줄은 따로 쓰세요. 한 줄에 쓰면 $ANDROID_HOME이 할당 전에 확장되어 NDK_HOME이 /ndk/...가 되고 Tauri가 Android NDK 오류를 보고합니다. macOS와 Android 빌드는 동시에 실행할 수 없습니다. [릴리스 흐름](docs/部署/发版流程.md)을 참고하세요.

## 기여

먼저 기존 이슈를 확인하세요. 변경할 내용을 적은 새 이슈를 여세요. 편집 전에 [AGENTS.md](AGENTS.md) §7의 세 가지 관문을 통과하세요. 편집 후 npm run build와 cargo test --lib를 실행하세요. 네이티브 View 변경은 규칙 21에 따라 에뮬레이터에서 주요 경로를 확인해야 합니다.

## 보안

- 주소와 암호는 앱 설정 디렉터리의 servers.json에 모드 0600으로 저장됩니다(현재 사용자만).
- 프로브는 회선 도달 여부만 확인합니다. 암호는 검증하지 않습니다. 잘못된 암호는 가짜 오프라인 전환 대신 로그인 페이지를 표시합니다.
- 연결 시 암호는 ?token=에 들어가고 서버가 쿠키로 바꿉니다. 주소록에서 암호를 비우고 페이지에서 입력할 수도 있습니다.
- 캐시 지우기는 휴대폰의 로컬 사본만 제거합니다. 컴퓨터의 파일이나 세션은 건드리지 않습니다.

보안 감사는 [docs/安全/](docs/安全/)에 있습니다.

## 문제 해결

[GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues)에 이슈를 여세요. 재현 단계, 휴대폰 모델, Android 버전을 적으세요. 네이티브 셸 문제라면 다음 로그도 추가하세요.

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## 라이선스

[GPL-2.0](LICENSE).
