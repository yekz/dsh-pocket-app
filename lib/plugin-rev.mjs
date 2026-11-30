/**
 * 插件集合版本号：电脑端告诉 App「我这台机器的插件包换代了」。
 *
 * 为什么要单独算一个，而不用页面 URL 里的 `rev`：
 * 那个 rev 是按插件产物的文件时间/大小算的，重装一次、复制一次目录、开发期重建一次
 * 都会变。手机端要是拿它当缓存键，等于每次本地构建都让缓存作废、每次重下 7.5 MB。
 *
 * 这里只按**插件包自己声明的版本号**（`package.json` 的 `version`）算，构建输出变了但
 * 版本没升就不变。于是「真正的插件升级」会换哈希，「本地重新打包」不会。
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 手机端按这个头认「电脑端插件版本」。改名字等于改契约，两边要一起改。 */
export const PLUGIN_REV_HEADER = 'x-dsh-pocket-plugin-rev';

/** 记多久重算一次。插件装上/升级不频繁，10 秒足够，也不至于每次探测都读一遍磁盘。 */
const CACHE_MS = 10_000;

/**
 * 把 `name@version` 列表压成一个短哈希。排序是为了与磁盘顺序无关。
 * @param {Array<[string, string]>} pairs
 * @returns {string}
 */
export function hashOfVersions(pairs) {
  const text = pairs
    .filter(([name, version]) => name && version)
    .map(([name, version]) => `${name}@${version}`)
    .sort()
    .join('\n');
  return createHash('sha1').update(text).digest('hex').slice(0, 16);
}

/**
 * 读一遍 `node_modules` 里所有包的版本号（含 `@scope/`）。
 * @param {string} nodeModules
 * @returns {Array<[string, string]>}
 */
export function collectVersions(nodeModules) {
  const out = [];
  let names;
  try {
    names = readdirSync(nodeModules);
  } catch {
    return out;
  }
  for (const name of names) {
    if (name.startsWith('.')) continue;
    const dirs = name.startsWith('@')
      ? (() => {
          try {
            return readdirSync(join(nodeModules, name)).map((sub) => join(name, sub));
          } catch {
            return [];
          }
        })()
      : [name];
    for (const dir of dirs) {
      try {
        const raw = readFileSync(join(nodeModules, dir, 'package.json'), 'utf8');
        const pkg = JSON.parse(raw);
        if (pkg?.name && pkg?.version) out.push([String(pkg.name), String(pkg.version)]);
      } catch {
        // 装了一半的包、没有 package.json 的目录：跳过，不能因为一个坏包让整台机器算不出哈希。
      }
    }
  }
  return out;
}

/**
 * 本插件所在的 profile 的 `node_modules`。
 *
 * 本文件位于 `<profile>/node_modules/dsh-pocket/lib/`，往上两级就是 node_modules。
 */
export function profileNodeModules() {
  return dirname(dirname(dirname(fileURLToPath(import.meta.url))));
}

let memo = { at: 0, dir: '', value: '' };

/**
 * 当前插件集合的版本哈希。读不到任何版本时返回空串（老版本/异常环境），
 * 手机端见到空串就不动缓存——宁可不失效，也不要每次都清。
 * @param {string} [nodeModules]
 * @returns {string}
 */
export function pluginSetHash(nodeModules = profileNodeModules()) {
  const now = Date.now();
  if (memo.dir === nodeModules && now - memo.at < CACHE_MS) return memo.value;
  const value = hashOfVersions(collectVersions(nodeModules));
  memo = { at: now, dir: nodeModules, value };
  return value;
}

/**
 * 某个插件包是否装在当前 profile。
 * 与 `pluginSetHash` 共用同一份 node_modules 扫描，但不做版本哈希——这里只问「在不在」。
 */
export function hasPlugin(name, nodeModules = profileNodeModules()) {
  if (typeof name !== 'string' || !name) return false;
  return collectVersions(nodeModules).some(([pkg]) => pkg === name);
}

/** 测试用：清掉记忆，下次重新读盘。 */
export function resetPluginSetHash() {
  memo = { at: 0, dir: '', value: '' };
}
