# Third-party notices · 第三方声明

Third-party material retains its original terms. The project license does not replace those terms. See the [offline texts](./app/src-tauri/licenses/NOTICES.txt) and [version history](./LICENSING.md).

The [Cargo inventory](./app/src-tauri/licenses/cargo-inventory.json) identifies normal dependency graphs for the three distribution targets, including macros. The [Rust notices](./app/src-tauri/licenses/RUST-NOTICES.txt) list corresponding sources, including MPL-covered files, and license texts. This inventory does not describe Gradle transitive dependencies or prove linkage of every listed crate.

## Application

| Material | Source and attribution | Terms |
| --- | --- | --- |
| Android Tailcat fork | [slopus/tailcat-kotlin](https://github.com/slopus/tailcat-kotlin/tree/705a8682c5ff954b8758f8fa9d91168e9d4612d1) · Tailscale Inc & contributors, slopus & contributors · [local changes](./app/src-tauri/android/tailcat/PROVENANCE.md) | [BSD-3-Clause](./app/src-tauri/android/tailcat/LICENSE) |
| Data-plane algorithms | [WNLUO 0.5.82](https://github.com/WNLUO/dsh-mobile-plugin/tree/v0.5.82) · [reference scope](./vendor/dsh-mobile-plugin/NOTICE.md) | [MIT](./vendor/dsh-mobile-plugin/LICENSE) |
| Brand marks | [Nwflower 0.22.2](https://github.com/Nwflower/dsh-claude-style/blob/v0.22.2/docs/THIRD_PARTY_NOTICES.md#lobe-icons) and LobeHub · extracted SVG paths and generated Android drawing data | [MIT · Nwflower](./licenses/Nwflower.txt) · [MIT · LobeHub](./licenses/LobeHub.txt) |
| Inter 4.001, JetBrains Mono 2.304, Noto Serif 2.015 | Web fonts and [static Android instances](./app/src-tauri/android/fonts/README.md) | [SIL OFL 1.1](./licenses/OFL-1.1.txt) |
| Tauri API, dialog, fs and updater JS packages | The Tauri Programme in the Commons Conservancy and Tauri Apps Contributors | [MIT option](./licenses/Tauri.txt) |
| jsQR 1.4.0, CameraX 1.3.4, ZXing core 3.5.3 | [jsQR](https://github.com/cozmo/jsQR), [AndroidX](https://github.com/androidx/androidx), [ZXing](https://github.com/zxing/zxing/tree/zxing-3.5.3) | [Apache-2.0](./licenses/Apache-2.0.txt) · [ZXing notices](./licenses/ZXing-NOTICE.txt) |
| webpki-roots 0.26.11 and 1.0.12 | [Mozilla CA root data via rustls](https://github.com/rustls/webpki-roots) | [CDLA-Permissive-2.0](./licenses/CDLA-Permissive-2.0.txt) |

Brand names and logos remain the property of their respective owners. OpenAI, Reflection and the Tencent mark use separate artwork identified by the upstream credits. No endorsement or trademark license is implied.

## Repository materials

- The [DSH backup](./backup/dsh-core/README.md) includes workspace sources from [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), Copyright (c) 2026 DeepSeek. See [MIT](./licenses/DeepSeek.txt). Compiled backups may contain additional third-party materials.
- Earlier plugin history in CHANGELOG.md and the legacy files in docs/assets (banner.jpg, dark-theme-bug.png, dark-theme-fixed.png, entry.jpg, interface.jpg, pocket-settings-en.png and pocket-settings-zh.png) originate in [shaobeichen/dsh-pocket](https://github.com/shaobeichen/dsh-pocket/tree/b383710f133328a9ede0b57139ef222679c25b26). They are excluded from this project's MITNC grant. See the [original project license](./licenses/GPL-2.0.txt) and any applicable separate rights.
- The old client/mobile tree was moved out when the repository split. Its [historical notice](https://github.com/yekz/dsh-pocket-app/blob/91e1573262ff9c74a16359303cfcf4c1adc774bc/client/mobile/LICENSE.dsh-web-mobile) identifies mexiaosqwq/dsh-web-mobile (MIT).
