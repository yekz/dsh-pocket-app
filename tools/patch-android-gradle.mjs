#!/usr/bin/env node
/**
 * app/src-tauri/gen/android 是 Tauri 生成的目录，且被 .gitignore 排除：
 * 每次 `tauri android init` 或 `tauri android build` 重新生成后，下面两处
 * 本地定制都会丢失，直接构建会得到一个「debug 签名 + 局域网 http 打不开 +
 * 白色自适应图标底」的包。这个脚本幂等地把它们补回去。
 *
 *   node ../tools/patch-android-gradle.mjs
 *
 * 定制项：
 *  1. build.gradle.kts 增加 release signingConfig（keystore 与密码走环境变量，
 *     默认 $HOME/.dsh/pocket-app.keystore + pocketdev，不随仓库走）。
 *  2. release buildType 使用该签名，并放行明文 http（局域网入口是 http://）。
 *  3. res/values/ic_launcher_background.xml 底色改成图标奶油色 #F2F3EE。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, '..', 'app');
const genDir = join(appDir, 'src-tauri', 'gen', 'android', 'app');

if (!existsSync(genDir)) {
  console.warn('[patch-android] 还没有 android 工程，先跑 npx tauri android init');
  process.exit(0);
}

const gradlePath = join(genDir, 'build.gradle.kts');
let gradle = readFileSync(gradlePath, 'utf8');
const original = gradle;

const SIGNING_BLOCK = `    // dsh-pocket:release-signing —— 自用签名，密码走环境变量，keystore 不进仓库
    signingConfigs {
        create("release") {
            val store = System.getenv("POCKET_KEYSTORE") ?: System.getProperty("user.home") + "/.dsh/pocket-app.keystore"
            storeFile = file(store)
            storePassword = System.getenv("POCKET_KEYSTORE_PASS") ?: "pocketdev"
            keyAlias = System.getenv("POCKET_KEY_ALIAS") ?: "pocket"
            keyPassword = System.getenv("POCKET_KEY_PASS") ?: "pocketdev"
        }
    }
`;

if (!gradle.includes('signingConfigs {') && gradle.includes('    buildTypes {')) {
  gradle = gradle.replace('    buildTypes {', `${SIGNING_BLOCK}    buildTypes {`);
}

const releaseMarker = 'getByName("release") {';
if (!gradle.includes('signingConfig = signingConfigs.getByName("release")')) {
  const idx = gradle.indexOf(releaseMarker);
  if (idx !== -1) {
    const insertAt = idx + releaseMarker.length;
    gradle =
      gradle.slice(0, insertAt) +
      `\n            // 局域网入口是 http://，release 也必须放行明文，否则手机上连不上内网\n            manifestPlaceholders["usesCleartextTraffic"] = "true"\n            signingConfig = signingConfigs.getByName("release")` +
      gradle.slice(insertAt);
  }
} else if (!gradle.includes('usesCleartextTraffic')) {
  gradle = gradle.replace(
    'signingConfig = signingConfigs.getByName("release")',
    'manifestPlaceholders["usesCleartextTraffic"] = "true"\n            signingConfig = signingConfigs.getByName("release")',
  );
}

if (gradle !== original) {
  writeFileSync(gradlePath, gradle);
  console.log('[patch-android] build.gradle.kts 已补上 release 签名与明文 http 放行');
} else {
  console.log('[patch-android] build.gradle.kts 已是目标状态');
}

const valuesDir = join(genDir, 'src', 'main', 'res', 'values');
if (existsSync(valuesDir)) {
  mkdirSync(valuesDir, { recursive: true });
  const colorPath = join(valuesDir, 'ic_launcher_background.xml');
  const wanted = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <color name="ic_launcher_background">#F2F3EE</color>
</resources>
`;
  const current = existsSync(colorPath) ? readFileSync(colorPath, 'utf8') : '';
  if (current !== wanted) {
    writeFileSync(colorPath, wanted);
    console.log('[patch-android] 自适应图标底色已设为 #F2F3EE');
  } else {
    console.log('[patch-android] 自适应图标底色已正确');
  }
}
