<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle" style="vertical-align: middle; margin-right: 12px;">DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv2-blue.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · Español · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> Una reconstrucción nativa del flujo completo de la sesión DSH, con cada tarjeta de herramientas rediseñada. Progreso de cada sesión de carrera y de la actual, todo de un vistazo.

## ## Contenidos

- - [Principios de diseño](#principios-de-diseño) · [Capturas de pantalla](#capturas de pantalla) · [Descargar](#descargar) · [Primera ejecución](#primera ejecución)
- - [Repositorios relacionados](#repositorios-relacionados) · [Desarrollo](#desarrollo) · [Seguridad](#seguridad) · [Obtener ayuda](#obtener-ayuda)

## ## Principios de diseño

### ### Lleve todo el flujo DSH a código nativo, no a un contenedor

Reconstruimos el flujo completo de la sesión DSH. Cada tarjeta de herramientas se dibuja como una Vista nativa: lecturas y escrituras de archivos, búsqueda, comandos de shell, preguntas, árboles de tareas, llamadas MCP, resaltados de diferencias, resaltados de códigos, salida ANSI y tarjetas de imágenes. Desde el primer token transmitido hasta el resultado de la última herramienta, todo se representa de forma nativa. El teléfono ejecuta un shell nativo: el flujo de sesión y las tarjetas de herramientas se dibujan mediante Kotlin Views, sin WebView.

### ### Progreso que puedes leer de un vistazo

Cada sesión en ejecución muestra su progreso general en la descripción general y el cajón. Dentro de la sesión actual, las listas de tareas, los árboles de subagentes, los objetivos y las tareas de equipo aparecen uno al lado del otro, y la barra de resumen y la superposición inferior muestran cada uno un nivel de detalle diferente. No es necesario tocar ni esperar una actualización. El progreso llega a ti.

### ### Más aspectos destacados

- - **Pantalla dividida y descripción general de la sesión.** En el escritorio, cada máquina obtiene una ventana secundaria nativa que puede arrastrar y cambiar de tamaño. Un clic presenta cada sesión en ejecución como una cuadrícula automática.
- - **Libreta de direcciones de varias máquinas.** Cada máquina mantiene hasta tres líneas: LAN, retransmisión y Tailcat, cada una con su propia contraseña y latencia. La LAN es lo primero y el cliente vuelve a conectarse automáticamente cuando llega a casa.
- - **Shell nativo de Android.** La barra superior, el cajón, la configuración y la página de chat son vistas de Kotlin. Cinco tipos de notificaciones tienen interruptores y canales separados, incluso en la pantalla de bloqueo.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## Capturas de pantalla

### ### Teléfono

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

### ### Escritorio

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## Descargar

Los paquetes de escritorio se crean en la máquina que los produce. Obtenga el paquete para su plataforma desde su propia versión.

| Platform | Version | Package |
| --- | --- | --- |
| Android (arm64) | 4.0.7 | [dsh-pocket-android-arm64.apk](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-android-arm64.apk) |
| macOS (Apple Silicon) | 4.0.7 | [dsh-pocket-macos-arm64.dmg](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-macos-arm64.dmg) |
| Windows (x64) | 4.0.7 | [dsh-pocket-windows-x64-setup.exe](https://github.com/yekz/dsh-pocket-app/releases/download/app-v4.0.7/dsh-pocket-windows-x64-setup.exe) |

Todos los lanzamientos están en [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases). Las actualizaciones son verificadas por el actualizador Tauri.

## ## Primera ejecución

1. En su computadora, abra Acceso telefónico en la configuración de DSH. La página muestra la dirección LAN y un código QR.
2. Conecte el teléfono al mismo WiFi. Toque Agregar computadora en la aplicación y escanee el código.
3. La línea y la contraseña se guardan juntas. La máquina aparece en la libreta de direcciones. El cliente recurre a Tailcat o retransmite cuando la LAN es inalcanzable.

## ## Tres respuestas honestas

**La página web funciona. ¿Por qué crear una aplicación?** Funciona, pero cada visita a la red pública cuesta la carga completa de la página. Cambiar de máquina significa otra navegación completa, y la libreta de direcciones, las sesiones y las líneas se recargan. El shell nativo reemplaza la página de sesión, el cajón y la configuración con vistas nativas. Cambiar de máquina ahora solo cambia el objetivo del relé y recarga los datos.

**¿Por qué no hay una versión para iOS?** El autor usa Android. El script de compilación todavía está ahí (`npm run ios`) pero nunca entró en el flujo de lanzamiento. Las relaciones públicas son bienvenidas si puedes probarlo en un dispositivo real.

**¿Por qué no una base de código para cada plataforma?** Lo intentamos primero. El shell y la página compartían un hilo principal de WebView y se ralentizaban mutuamente. Android se mudó a Kotlin nativo. Desktop mantuvo el shell web. Ambas partes llaman a las mismas funciones comerciales de Rust.

## ## Repositorios relacionados

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## Desarrollo

Necesita el Nodo 22 o posterior y la cadena de herramientas Rust. Android también necesita JDK 17, Android SDK y NDK. El contrato de ingeniería está en [AGENTS.md](AGENTS.md).

```sh
aplicación de CD
instalación npm
npm run dev # solo interfaz (vite)
npm ejecuta la aplicación de escritorio # en modo de desarrollo (tauri dev)
npm run mac # macOS .app (compilado solo en Mac)
npm run win # Windows NSIS (compilado solo en Windows)
npm ejecutar android # Android APK (aarch64)
```

Verificar y liberar:

```sh
aplicación de CD && npm ejecutar compilación
aplicación de cd/src-tauri && prueba de carga --lib
```

> Escribe las tres líneas `export` por separado. En una línea, `$ANDROID_HOME` se expande antes de la asignación, `NDK_HOME` se convierte en `/ndk/...` y Tauri informa un NDK de Android no válido. Las compilaciones de macOS y Android no pueden ejecutarse en paralelo. Consulte el [flujo de lanzamiento] (docs/部署/发版流程.md).

## ## Contribuyendo

Primero verifique los problemas existentes. Abra una nueva edición que describa lo que planea cambiar. Antes de editar, pase las tres puertas en [AGENTS.md](AGENTS.md) §7. Después de editar, ejecute `npm run build` y `cargo test --lib`. Para cambios en la vista nativa, recorra el camino principal en un emulador como lo requiere la regla 21.

## ## Seguridad

- - Las direcciones y contraseñas se encuentran en `servers.json` en el directorio de configuración de la aplicación con el modo `0600` (solo usuario actual).
- - Las sondas sólo comprueban la accesibilidad de la línea. No validan las contraseñas: una contraseña incorrecta muestra la página de inicio de sesión en lugar de un cambio de conexión falso.
- - La contraseña ingresa en `?token=` al conectarse y el servidor la convierte en una cookie. Deje la contraseña vacía en la libreta de direcciones y escríbala en la página si lo prefiere.
- - Borrar el caché solo elimina las copias locales en el teléfono. Nunca toca archivos o sesiones en la computadora.

Las auditorías de seguridad se encuentran en [docs/安全/](docs/安全/).

## ## Obteniendo ayuda

Abra una incidencia en [Problemas de GitHub](https://github.com/yekz/dsh-pocket-app/issues). Incluye pasos de reproducción, modelo de teléfono y versión de Android. Para problemas de shell nativo, agregue este registro:

```sh
adb shell gato /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## Licencia

[GPL-2.0](LICENSE).
