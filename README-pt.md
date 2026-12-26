<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · <a href="README-fr.md">Français</a> · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · Português · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> Uma reconstrução nativa do fluxo completo da sessão DSH, com cada cartão de ferramenta redesenhado. Progresso de cada sessão de corrida e da sessão atual, tudo num piscar de olhos.

## ## Conteúdo

- - [Princípios de design](#princípios de design) · [Capturas de tela](#capturas de tela) · [Download](#download) · [Primeira execução](#primeira execução)
- - [Repositórios relacionados](#repositórios-relacionados) · [Desenvolvimento](#desenvolvimento) · [Segurança](#segurança) · [Obtendo ajuda](#getting-help)

## ## Princípios de design

### ### Traga todo o fluxo DSH para código nativo, não para um wrapper

Reconstruímos o fluxo completo da sessão DSH. Cada cartão de ferramenta é desenhado como uma visualização nativa: leituras e gravações de arquivos, pesquisa, comandos de shell, perguntas, árvores de tarefas, chamadas MCP, destaques de diferenças, destaques de código, saída ANSI e cartões de imagem. Desde o primeiro token transmitido até o último resultado da ferramenta, tudo é renderizado nativamente. O telefone executa um shell nativo: o fluxo da sessão e os cartões de ferramentas são desenhados por Kotlin Views, sem WebView.

### ### Progresso que você pode ler rapidamente

Cada sessão em execução mostra seu progresso geral na visão geral e na gaveta. Dentro da sessão atual, listas de tarefas, árvores de subagentes, metas e tarefas de equipe aparecem lado a lado, com a barra de resumo e a sobreposição inferior mostrando cada uma um nível diferente de detalhe. Você não precisa clicar ou esperar por uma atualização. O progresso vem até você.

### ### Mais destaques

- - **Tela dividida e visão geral da sessão.** No desktop, cada máquina recebe uma janela secundária nativa que você pode arrastar e redimensionar. Um clique apresenta cada sessão em execução como uma grade automática.
- - **Catálogo de endereços de várias máquinas.** Cada máquina mantém até três linhas: LAN, relé e Tailcat, cada uma com sua própria senha e latência. A LAN vem primeiro e o cliente volta automaticamente quando você chega em casa.
- - **Shell nativo do Android.** A barra superior, a gaveta, as configurações e a página de bate-papo são visualizações Kotlin. Cinco tipos de notificação possuem interruptores e canais separados, inclusive na tela de bloqueio.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## Capturas de tela

### ### Telefone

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

### ### Área de trabalho

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## Download

> **Confira a versão antes de baixar.** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [Licenças](./LICENSING.md)

Abra a [versão mais recente](https://github.com/yekz/dsh-pocket-app/releases/latest) e, na seção Assets, escolha o instalador da sua plataforma conforme a tabela abaixo.

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

Se a versão mais recente não incluir o seu instalador, procure no [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases) a versão mais recente que o inclua. As atualizações são verificadas pelo atualizador Tauri.

## ##Primeira execução

1. No seu computador, abra Acesso ao telefone nas configurações de DSH. A página mostra o endereço LAN e um código QR.
2. Conecte o telefone ao mesmo WiFi. Toque em Adicionar computador no aplicativo e leia o código.
3. A linha e a senha são salvas juntas. A máquina aparece no catálogo de endereços. O cliente recorre ao Tailcat ou retransmite quando a LAN está inacessível.

## ## Três respostas honestas

**A página da web funciona. Por que criar um aplicativo?** Funciona, mas cada visita à rede pública custa o carregamento completo da página. Trocar de máquina significa outra navegação completa, e o catálogo de endereços, sessões e linhas são recarregados. O shell nativo substitui a página, a gaveta e as configurações da sessão por visualizações nativas. A comutação de máquinas agora apenas altera o alvo do relé e recarrega os dados.

**Por que não há versão para iOS?** O autor usa Android. O script de construção ainda está lá (`npm run ios`), mas nunca entrou no fluxo de lançamento. PRs são bem-vindos se você puder testá-los em um dispositivo real.

**Por que não uma base de código para cada plataforma?** Tentamos isso primeiro. O shell e a página compartilhavam um thread principal do WebView e diminuíam a velocidade um do outro. Android mudou para Kotlin nativo. Desktop manteve o web shell. Ambos os lados chamam as mesmas funções de negócios do Rust.

## ## Repositórios relacionados

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## Desenvolvimento

Você precisa do Node 22 ou mais recente e do conjunto de ferramentas Rust. O Android também precisa de JDK 17, Android SDK e NDK. O contrato de engenharia está em [AGENTS.md](AGENTS.md).

```sh
aplicativo de CD
instalação npm
npm run dev # apenas frontend (vite)
npm executa desktop # aplicativo de desktop no modo dev (tauri dev)
npm run mac # macOS .app (construído apenas em Mac)
npm run win # Windows NSIS (compilar apenas no Windows)
npm executar android # Android APK (aarch64)
```

Verifique e libere:

```sh
cd app && npm run build
cd app/src-tauri && teste de carga --lib
```

> Escreva as três linhas `export` separadamente. Em uma linha, `$ANDROID_HOME` se expande antes da atribuição, `NDK_HOME` se torna `/ndk/...` e Tauri relata um Android NDK inválido. As compilações do macOS e do Android não podem ser executadas em paralelo. Consulte o [fluxo de lançamento](docs/部署/发版流程.md).

## ## Contribuindo

Verifique primeiro os problemas existentes. Abra uma nova edição descrevendo o que você planeja mudar. Antes de editar, passe pelos três portões em [AGENTS.md](AGENTS.md) §7. Após a edição, execute `npm run build` e `cargo test --lib`. Para alterações de visualização nativa, siga o caminho principal em um emulador conforme exigido pela regra 21.

## ## Segurança

- - Endereços e senhas ficam em `servers.json` no diretório de configuração do aplicativo com modo `0600` (somente usuário atual).
- - As sondas apenas verificam a acessibilidade da linha. Eles não validam senhas: uma senha errada mostra a página de login em vez de uma troca offline falsa.
- - A senha entra em `?token=` na conexão e o servidor a transforma em um cookie. Deixe a senha vazia na agenda e digite-a na página se preferir.
- - Limpar o cache remove apenas cópias locais do telefone. Ele nunca toca em arquivos ou sessões no computador.

As auditorias de segurança estão em [docs/安全/](docs/安全/).

## ## Obtendo ajuda

Abra um problema em [GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues). Inclua etapas de reprodução, modelo de telefone e versão do Android. Para problemas de shell nativo, adicione este log:

```sh
adb shell cat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## Licença

[MITNC-1.0](./LICENSE). Os materiais de terceiros mantêm as licenças originais. [↗](./THIRD_PARTY_NOTICES.md)
