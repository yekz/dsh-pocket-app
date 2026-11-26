// L-10：run_code 折叠预览必须从 code 字段取摘要。
// 只取 command/cmd/description 时，run_code 的参数没有这些键，
// toolPreview 回退成整包 JSON，折叠行里就是一截原始 JSON 噪声。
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

test('toolPreview 的 run_code 分支包含 code 键', () => {
  const body = bodyOf(src, 'fun toolPreview(');
  const branch = body.match(/n\.contains\("run_code"\)[\s\S]*?arrayOf\(([^)]*)\)/);
  assert.ok(branch, '找不到 run_code 分支的 keys 数组');
  assert.match(branch[1], /"code"/, 'run_code 折叠预览必须从 code 字段取摘要');
});
