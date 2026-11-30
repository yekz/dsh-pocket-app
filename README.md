# dsh-pocket-app

> DSH Pocket 的桌面与安卓客户端。管理多台电脑，内网优先、中转与 Tailcat 兜底、回家自动切回内网。

本仓是原 `dsh-pocket` 单仓拆分后留下的主体。插件、relay 与积分插件已各自独立：

- [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) — DSH 宿主插件
- [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) — 自建中转服务端
- [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) — 积分与界面插件

## 亮点

- **多电脑地址簿**：一台电脑最多三条线路，内网 / 中转 / Tailcat 各有密码。
- **内网优先**：点会话先探内网，不通再按线路状态走中转或 Tailcat；后台回探内网，通了自动切回。
- **扫码添加**：扫电脑上「手机访问」的二维码，线路与密码一次配齐。
- **工作区抽屉**：按电脑 → 项目 → 会话三级挑会话，原生壳与桌面端各有一份。
- **安卓原生壳**：顶栏、抽屉、设置、聊天页用 Kotlin View 绘制，性能不再受 WebView 流式渲染拖累。
- **桌面壳**：Tauri v2，加载本地页与远程页。

详见 [app/README.md](app/README.md)。

## 构建

```sh
cd app
npm run mac       # macOS dmg
npm run android   # Android APK
```

发版流程见 [docs/部署/发版流程.md](docs/部署/发版流程.md)。

## License

GPL-2.0。
