<h1 align="center">DSH Pocket</h1>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · Русский · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: сеансы на телефоне и прогресс Agent" width="100%">
</p>

> Нативная перестройка полного потока сеансов DSH. Каждая карточка инструмента перерисована. Прогресс всех активных сеансов и текущего сеанса виден с первого взгляда.

<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
</p>

## Содержание

- [Принципы](#принципы) · [Скриншоты](#скриншоты) · [Загрузка](#загрузка) · [Первый запуск](#первый-запуск)
- [Репозитории](#репозитории) · [Разработка](#разработка) · [Безопасность](#безопасность) · [Помощь](#помощь)

## Принципы

### Перенести весь DSH в нативный код, а не обёртку

Мы заново создали полный поток сеансов DSH. Каждая карточка инструмента рисуется нативным View: чтение и запись файлов, поиск, команды терминала, вопросы, дерево задач, вызовы MCP, подсветка diff, подсветка кода, вывод ANSI и изображения. От первого потока токена до последнего результата инструмента всё отображается нативно. На телефоне работает нативная оболочка: поток сеансов и карточки инструментов рисует Kotlin View без WebView.

### Прогресс, который читается с первого взгляда

Каждый активный сеанс показывает общий прогресс в обзоре и в ящике. Внутри текущего сеанса список задач, дерево субагентов, цели и задачи команды расположены рядом. Сводная полоса и нижняя панель показывают разные уровни детализации. Не нужно нажимать и ждать обновления. Прогресс приходит к вам.

### Другие возможности

- **Разделённый экран и обзор сеансов.** На рабочем столе каждый компьютер получает нативное дочернее окно, которое можно тянуть и изменять. Одним нажатием все активные сеансы раскладываются в автоматическую сетку.
- **Адресная книга для нескольких компьютеров.** Каждый компьютер хранит до трёх линий: локальная сеть, ретранслятор и Tailcat. У каждой свой пароль и задержка. Локальная сеть идёт первой, и клиент автоматически возвращается к ней дома.
- **Нативная оболочка Android.** Верхняя панель, ящик, настройки и страница чата — Kotlin View. Пять типов уведомлений имеют отдельные переключатели и каналы, включая экран блокировки.

## Скриншоты

### Телефон

<table>
<tr>
<td><img src="docs/assets/screenshots/mobile-task-tree.webp" alt="Дерево задач" width="180"><br>Дерево задач и прогресс цели</td>
<td><img src="docs/assets/screenshots/mobile-i18n-migration.jpg" alt="Локализация" width="180"><br>Локализация и diff кода</td>
<td><img src="docs/assets/screenshots/mobile-credits-status.jpg" alt="Кредиты и квота" width="180"><br>Квота OpenCode и кредиты</td>
<td><img src="docs/assets/screenshots/mobile-diff.webp" alt="diff" width="180"><br>diff файла и результаты</td>
<td><img src="docs/assets/screenshots/mobile-unread.webp" alt="Непрочитано" width="180"><br>Состояние непрочитанного сеанса</td>
</tr>
<tr>
<td><img src="docs/assets/screenshots/mobile-repo-audit.webp" alt="Аудит" width="180"><br>Аудит документации нескольких репозиториев</td>
<td><img src="docs/assets/screenshots/mobile-context-stats.webp" alt="Статистика" width="180"><br>Статистика контекста и сеанса</td>
<td><img src="docs/assets/screenshots/mobile-model-picker.webp" alt="Модель" width="180"><br>Выбор модели</td>
<td><img src="docs/assets/screenshots/mobile-workspaces.webp" alt="Рабочие пространства" width="180"><br>Ящик рабочих пространств и смена компьютера</td>
<td><img src="docs/assets/screenshots/mobile-theme-colors.webp" alt="Цвета темы" width="180"><br>Выбор цвета темы</td>
</tr>
</table>

### Рабочий стол

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Разделённый экран" width="100%"><br>Разделение между компьютерами одним нажатием</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Обзор" width="100%"><br>Обзор сеансов и список рабочих пространств</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Сеанс" width="100%"><br>Страница сеанса и выполнение инструментов</td>
</tr>
</table>

## Загрузка

Пакеты для рабочего стола собираются на машине, где они создаются. Пакет для вашей платформы получите в соответствующем релизе.

| Платформа | Версия | Пакет |
| --- | --- | --- |
| Android (arm64) | 4.0.7 | [dsh-pocket-android-arm64.apk](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-android-arm64.apk) |
| macOS (Apple Silicon) | 4.0.7 | [dsh-pocket-macos-arm64.dmg](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-macos-arm64.dmg) |
| Windows (x64) | 4.0.7 | [dsh-pocket-windows-x64-setup.exe](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-windows-x64-setup.exe) |

Все релизы находятся на [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases). Обновления проверяет Tauri updater.

## Первый запуск

1. На компьютере откройте «Доступ с телефона» в настройках DSH. Страница покажет адрес локальной сети и QR-код.
2. Подключите телефон к той же WiFi. В приложении нажмите «Добавить компьютер» и отсканируйте код.
3. Линия и пароль сохраняются вместе. Компьютер появляется в адресной книге. Если локальная сеть недоступна, клиент переключается на Tailcat или ретранслятор.

## Три честных ответа

**Веб-страница работает. Зачем приложение.** Она работает, но каждый вход через внешнюю сеть требует полной загрузки страницы. При смене компьютера происходит ещё одна навигация, и адресная книга, сеансы и линии загружаются заново. Нативная оболочка заменяет страницу сеанса, ящик и настройки на нативные View. Смена компьютера теперь лишь меняет цель ретранслятора и перечитывает данные.

**Почему нет сборки для iOS.** Автор использует Android. Скрипт сборки остался, но не попал в процесс релиза. PR приветствуются, если вы можете проверить его на реальном устройстве.

**Почему не единая кодовая база для всех платформ.** Мы сначала попробовали. Оболочка и страница делили один главный поток WebView и замедляли друг друга. Android перешёл на нативный Kotlin. Рабочий стол оставил веб-оболочку. Обе стороны вызывают одни и те же бизнес-функции Rust.

## Репозитории

| Репозиторий | Ответственность |
| --- | --- |
| dsh-pocket-app (этот) | Нативная оболочка Tauri для рабочего стола и Android. Страница сеанса, адресная книга, локальная сеть с автоматическим возвратом, ящик рабочих пространств, уведомления |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | Плагин DSH: настройки доступа с телефона, локальный прокси, пароли и ограничения частоты, входы в локальную и внешнюю сеть |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Самостоятельный ретранслятор: пересылка через внешнюю сеть, аутентификация регистрации, сценарии nginx и systemd |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Плагин кредитов и стилей: баланс коннектора и кредиты, капсула боковой панели, правки стилей |

## Разработка

Нужны Node 22 или новее и инструменты Rust. Для Android также нужны JDK 17, Android SDK и NDK. Инженерный договор в [AGENTS.md](AGENTS.md).

```sh
cd app
npm install
npm run dev            # только фронтенд (vite)
npm run desktop        # рабочий стол в режиме разработки (tauri dev)
npm run mac            # macOS .app (только на Mac)
npm run win            # Windows NSIS (только на Windows)
npm run android        # Android APK (aarch64)
```

Проверка и релиз:

```sh
cd app && npm run build
cd app/src-tauri && cargo test --lib
node --test test/guards/i18n*.test.js
```

> Пишите три строки export отдельно. В одной строке $ANDROID_HOME раскрывается до присваивания, NDK_HOME становится /ndk/..., и Tauri сообщает о неверном Android NDK. Сборки macOS и Android не могут идти параллельно. См. [процесс релиза](docs/部署/发版流程.md).

## Участие

Сначала проверьте существующие issue. Откройте новое issue с описанием планируемых изменений. Перед правкой пройдите три ворота в [AGENTS.md](AGENTS.md) §7. После правки запустите npm run build и cargo test --lib. Для изменений нативных View пройдите основной путь в эмуляторе, как требует правило 21.

## Безопасность

- Адреса и пароли хранятся в servers.json в каталоге настроек приложения с режимом 0600 (только текущий пользователь).
- Проверки определяют только доступность линии. Пароли не проверяются: неверный пароль показывает страницу входа, а не ложное отключение.
- При подключении пароль идёт в ?token=, а сервер превращает его в cookie. Можно оставить пароль пустым в адресной книге и ввести его на странице.
- Очистка кэша удаляет только локальные копии на телефоне. Файлы и сеансы на компьютере не затрагиваются.

Аудиты безопасности в [docs/安全/](docs/安全/).

## Помощь

Откройте issue на [GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues). Укажите шаги воспроизведения, модель телефона и версию Android. Для проблем с нативной оболочкой добавьте журнал:

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## Лицензия

[GPL-2.0](LICENSE).
