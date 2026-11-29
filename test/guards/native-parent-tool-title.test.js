// 父工具行要和网页同口径：先显示 description 标题，代码留作兜底。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const src = readNative('ChatToolText.kt');

function bodyOf(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, '找不到函数：' + signature);
  const open = source.indexOf('{', start + signature.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('函数没有闭合：' + signature);
}

test('run_code 折叠行先取 description 作标题，再退回 code', () => {
  const body = bodyOf(src, 'fun toolPreview(');
  const branch = body.match(/n\.contains\("run_code"\)[\s\S]*?arrayOf\(([^)]*)\)/);
  assert.ok(branch, '找不到 run_code 分支的 keys 数组');
  const keys = [...branch[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.equal(keys[0], 'description', '父工具标题要用 description');
  assert.ok(keys.includes('code'), '没有标题时仍要退回 code，不能露出整包 JSON');
});

test('实时刷新与结果落地共用同一个预览入口', () => {
  const live = readNative('ChatTurnRenderer.kt');
  assert.match(live, /row\.prev\.text = toolPreview\(name, args\)/, '流式刷新走 toolPreview');
  const chat = readNative('NativeChatView.kt');
  const result = bodyOf(chat, 'private fun applyToolResult(');
  assert.match(result, /row\.prev\.text = toolPreview\(name, args\)/, '结果落地走 toolPreview');
});