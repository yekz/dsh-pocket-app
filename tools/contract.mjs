// 契约加载器：canon.json 只装配域文件，不内联事实。
// 仿 startkit canon.d 的做法：域事实变更只改对应 domains/*.json。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function flatten(value, prefix = '', out = {}) {
  for (const [key, item] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (item && typeof item === 'object' && !Array.isArray(item)) flatten(item, name, out);
    else out[name] = item;
  }
  return out;
}

export function loadContract(root = process.cwd()) {
  const canon = JSON.parse(readFileSync(join(root, 'contracts/canon.json'), 'utf8'));
  const domains = {};
  for (const name of canon.domains) {
    domains[name] = JSON.parse(readFileSync(join(root, `contracts/domains/${name}.json`), 'utf8'));
  }
  return {
    canon,
    domains,
    facts: flatten(domains),
    retiredComponents: domains.linkage?.retiredComponents ?? [],
    currentDocs: domains.linkage?.currentDocs ?? [],
  };
}

/** 事实键转跨语言常量名：protocol.logoutPath → LOGOUT_PATH。 */
export function symbolOf(key) {
  return key
    .split('.')
    .slice(1)
    .join('_')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toUpperCase();
}
