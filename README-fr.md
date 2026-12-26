<h1 align="center"><img src="app/src-tauri/icons/icon.png" alt="DSH Pocket" width="48" align="middle">&nbsp;&nbsp;DSH Pocket</h1>
<p align="center">
  <a href="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml"><img src="https://github.com/yekz/dsh-pocket-app/actions/workflows/test.yml/badge.svg" alt="Test"></a>
  <a href="https://github.com/yekz/dsh-pocket-app/releases/latest"><img src="https://img.shields.io/github/v/release/yekz/dsh-pocket-app" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="License"></a>
  <img src="https://img.shields.io/badge/i18n-15%20languages-blue" alt="i18n">
</p>

<p align="center">
  <a href="README.md">中文</a> · <a href="README-en.md">English</a> · <a href="README-ja.md">日本語</a> · <a href="README-ko.md">한국어</a> · <a href="README-ru.md">Русский</a> · <a href="README-hi.md">हिन्दी</a> · <a href="README-es.md">Español</a> · Français · <a href="README-ar.md">العربية</a> · <a href="README-bn.md">বাংলা</a> · <a href="README-pt.md">Português</a> · <a href="README-ur.md">اردو</a> · <a href="README-id.md">Bahasa Indonesia</a> · <a href="README-de.md">Deutsch</a> · <a href="README-tr.md">Türkçe</a>

</p>

<p align="center">
  <img src="docs/assets/hero.png" alt="DSH Pocket: mobile session flow and Agent progress" width="100%">
</p>

> Une reconstruction native du flux complet de la session DSH, avec chaque carte outil redessinée. Progrès pour chaque séance de course et celle en cours, le tout en un coup d'œil.

## ## Contenu

- - [Principes de conception](#principes de conception) · [Captures d'écran](#screenshots) · [Télécharger](#download) · [Première exécution](#first-run)
- - [Dépôts associés](# Related-dépôts) · [Développement](#development) · [Sécurité](#security) · [Obtenir de l'aide](#getting-help)

## ## Principes de conception

### ### Intégrez l'intégralité du flux DSH dans du code natif, pas dans un wrapper

Nous avons reconstruit le flux complet de la session DSH. Chaque carte d'outils est dessinée comme une vue native : lectures et écritures de fichiers, recherche, commandes shell, questions, arborescences de tâches, appels MCP, mises en évidence des différences, mises en évidence du code, sortie ANSI et cartes d'images. Du premier jeton diffusé au dernier résultat de l’outil, tout s’affiche de manière native. Le téléphone exécute un shell natif : le flux de session et les cartes d'outils sont dessinés par Kotlin Views, sans WebView.

### ### Des progrès que vous pouvez lire en un coup d'œil

Chaque session en cours affiche sa progression globale dans l'aperçu et le tiroir. Dans la session en cours, les listes de tâches, les arborescences de sous-agents, les objectifs et les tâches d'équipe apparaissent côte à côte, la barre récapitulative et la superposition inférieure affichant chacune un niveau de détail différent. Vous n'avez pas besoin d'appuyer sur ou d'attendre une actualisation. Le progrès vient à vous.

### ### Plus de faits saillants

- - **Écran partagé et aperçu de la session.** Sur le bureau, chaque machine dispose d'une fenêtre enfant native que vous pouvez faire glisser et redimensionner. Un clic présente chaque session en cours sous forme de grille automatique.
- - **Carnet d'adresses multi-machines.** Chaque machine conserve jusqu'à trois lignes : LAN, relais et Tailcat, chacune avec son propre mot de passe et sa propre latence. Le réseau local passe en premier et le client revient automatiquement lorsque vous rentrez chez vous.
- - **Shell Android natif.** La barre supérieure, le tiroir, les paramètres et la page de discussion sont des vues Kotlin. Cinq types de notifications disposent de commutateurs et de canaux distincts, y compris sur l'écran de verrouillage.
- **One-click native and web mode switch.** Switch the same session between native views and the web page. Use native mode for tool cards and progress. Use web mode for the full page and extensions.
- **No user data collection.** This app has no tracking, analytics, or telemetry. Sessions, addresses, and access passwords stay on your phone and computer. Remote access only uses the LAN, your own relay, or a direct Tailcat connection that you configure.
- **Manage many machines in one place.** Add as many computers as you need to the address book. Each computer keeps its own lines, access password, and workspace list. Switch computers without scanning again. Sessions, progress, and file entries switch with it.

## ## Captures d'écran

### ### Téléphone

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

### ### Bureau

<table>
<tr>
<td><img src="docs/assets/screenshots/desktop-split-screen.webp" alt="Split screen" width="100%"><br>One-click split screen across machines</td>
<td><img src="docs/assets/screenshots/desktop-dashboard.webp" alt="Overview" width="100%"><br>Session overview and workspace list</td>
</tr>
<tr>
<td colspan="2"><img src="docs/assets/screenshots/desktop-session.webp" alt="Session" width="100%"><br>Session page and tool execution</td>
</tr>
</table>

## ## Télécharger

> **Vérifiez la version avant le téléchargement.** app-v4.0.0 – app-v4.0.30 · [GPLv2](https://github.com/yekz/dsh-pocket-app/blob/app-v4.0.30/LICENSE) · [Licences](./LICENSING.md)

Ouvrez la [dernière version](https://github.com/yekz/dsh-pocket-app/releases/latest) et choisissez, dans la section Assets, le programme d’installation correspondant à votre plateforme d’après le tableau.

| Platform | Package |
| --- | --- |
| Android (arm64) | `dsh-pocket-android-arm64.apk` |
| macOS (Apple Silicon) | `dsh-pocket-macos-arm64.dmg` |
| Windows (x64) | `dsh-pocket-windows-x64-setup.exe` |

Si votre programme d’installation ne figure pas dans la dernière version, consultez [GitHub Releases](https://github.com/yekz/dsh-pocket-app/releases) pour trouver la version la plus récente qui l’inclut. Les mises à jour sont vérifiées par le programme de mise à jour Tauri.

## ## Première exécution

1. Sur votre ordinateur, ouvrez Accès au téléphone dans les paramètres DSH. La page affiche l'adresse LAN et un code QR.
2. Connectez le téléphone au même WiFi. Appuyez sur Ajouter un ordinateur dans l'application et scannez le code.
3. La ligne et le mot de passe sont enregistrés ensemble. La machine apparaît dans le carnet d'adresses. Le client revient à Tailcat ou au relais lorsque le réseau local est inaccessible.

## ## Trois réponses honnêtes

**La page Web fonctionne. Pourquoi créer une application ?** Cela fonctionne, mais chaque visite sur le réseau public coûte le chargement d'une page complète. Changer de machine signifie une autre navigation complète, et le carnet d'adresses, les sessions et les lignes se rechargent tous. Le shell natif remplace la page de session, le tiroir et les paramètres par des vues natives. Changer de machine modifie désormais uniquement la cible du relais et recharge les données.

**Pourquoi n'y a-t-il pas de version iOS ?** L'auteur utilise Android. Le script de construction est toujours là (« npm run ios ») mais n'est jamais entré dans le flux de publication. Les PR sont les bienvenus si vous pouvez le tester sur un appareil réel.

**Pourquoi pas une base de code pour chaque plateforme ?** Nous avons d'abord essayé cela. Le shell et la page partageaient un thread principal WebView et se ralentissaient mutuellement. Android est passé à Kotlin natif. Desktop a conservé le shell Web. Les deux parties appellent les mêmes fonctions commerciales Rust.

## ## Dépôts associés

| Repository | Responsibility |
| --- | --- |
| dsh-pocket-app (this one) | Desktop Tauri shell and Android native shell: session page, multi-machine address book, LAN first with automatic fallback, workspace drawer, notifications |
| [dsh-pocket-plugin](https://github.com/yekz/dsh-pocket-plugin) | DSH host plugin: Phone access settings page, local proxy, passwords and rate limits, LAN and public entry points |
| [dsh-pocket-relay](https://github.com/yekz/dsh-pocket-relay) | Self-hosted relay: public forwarding, registration auth, nginx and systemd deployment scripts |
| [dsh-connect-credits](https://github.com/yekz/dsh-connect-credits) | Credits and styling plugin: connector balance and credits, sidebar capsule, style adjustments |

## ## Développement

Vous avez besoin de Node 22 ou plus récent et de la chaîne d'outils Rust. Android a également besoin du JDK 17, du SDK Android et du NDK. Le contrat d'ingénierie se trouve dans [AGENTS.md](AGENTS.md).

```sh
application cd
installation npm
npm run dev # frontend uniquement (vite)
npm run desktop # application de bureau en mode développement (tauri dev)
npm run mac # macOS .app (construit sur un Mac uniquement)
npm run win # Windows NSIS (version sous Windows uniquement)
npm exécuter Android # Android APK (aarch64)
```

Vérifier et libérer :

```sh
application cd && npm run build
cd app/src-tauri && test de chargement --lib
```

> Écrivez les trois lignes `export` séparément. Sur une ligne, `$ANDROID_HOME` se développe avant l'affectation, `NDK_HOME` devient `/ndk/...` et Tauri signale un NDK Android non valide. Les versions macOS et Android ne peuvent pas s'exécuter en parallèle. Consultez le [flux de version] (docs/部署/发版流程.md).

## ## Contribuer

Vérifiez d'abord les problèmes existants. Ouvrez un nouveau numéro décrivant ce que vous envisagez de changer. Avant d'éditer, passez les trois portes dans [AGENTS.md](AGENTS.md) §7. Après l'édition, exécutez `npm run build` et `cargo test --lib`. Pour les modifications de vue native, parcourez le chemin principal dans un émulateur comme l'exige la règle 21.

## ## Sécurité

- - Les adresses et mots de passe se trouvent dans « servers.json » dans le répertoire de configuration de l'application avec le mode « 0600 » (utilisateur actuel uniquement).
- - Les sondes vérifient uniquement l'accessibilité de la ligne. Ils ne valident pas les mots de passe : un mauvais mot de passe affiche la page de connexion au lieu d'un faux commutateur hors ligne.
- - Le mot de passe entre dans `?token=` lors de la connexion, et le serveur le transforme en cookie. Laissez le mot de passe vide dans le carnet d'adresses et saisissez-le dans la page si vous préférez.
- - Vider le cache supprime uniquement les copies locales sur le téléphone. Il ne touche jamais aux fichiers ou aux sessions sur l'ordinateur.

Les audits de sécurité se trouvent dans [docs/安全/](docs/安全/).

## ## Obtenir de l'aide

Ouvrez un problème sur [GitHub Issues](https://github.com/yekz/dsh-pocket-app/issues). Incluez les étapes de reproduction, le modèle de téléphone et la version Android. Pour les problèmes de shell natif, ajoutez ce journal :

```sh
adb shell chat /data/data/com.yekz.dshpocket/pocket-log.txt
```

## ## Licence

[MITNC-1.0](./LICENSE). Les contenus tiers conservent leurs licences. [↗](./THIRD_PARTY_NOTICES.md)
