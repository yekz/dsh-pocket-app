// 生成物禁手改：磁盘内容必须由 contracts/ 域文件逐字节生成。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadContract } from '../../tools/contract.mjs';
import { renderAll } from '../../tools/gen-contracts.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const contract = loadContract(root);
const rendered = renderAll(contract);

test('三端生成物与契约源逐字节一致', () => {
  for (const [rel, expected] of Object.entries(rendered)) {
    const actual = readFileSync(`${root}/${rel}`, 'utf8');
    assert.equal(actual, expected, `${rel} 已过期：改 contracts/domains/*.json 后跑 npm run gen:contracts`);
  }
});

test('生成物都带 GEN:BLOCK 头，指向唯一真源', () => {
  for (const [rel, content] of Object.entries(rendered)) {
    assert.match(content, /GEN:BLOCK contract/, `${rel} 缺少生成标记`);
    assert.match(content, /contracts\/domains/, `${rel} 未指向事实源`);
  }
});
