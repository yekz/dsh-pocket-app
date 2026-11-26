// 斜杠指令面板守卫：任意位置斜杠识别 + 面板身份隔离。
// 现象：输入文字后再敲斜杠不展开/不过滤；斜杠联动不应劫持模型或权限面板。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNative } from '../helpers/native-source.js';

const chat = readNative('NativeChatView.kt');
const panel = readNative('NativeInlinePanel.kt');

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

test('斜杠指令只在行首或空白后识别，URL 与分数不误触', () => {
  const fn = bodyOf(chat, 'private fun commandToken(');
  assert.match(fn, /lastIndexOf\('\/'/, '从后往前找最后一个斜杠');
  assert.match(fn, /isWhitespace\(\)/, '斜杠前一字符必须是空白或行首');
  assert.match(fn, /substring\(/, '取斜杠之后的词作搜索词');
});

test('输入框任意位置的斜杠都展开加号面板并注入搜索词', () => {
  const watcher = bodyOf(chat, 'private fun attachSlashWatcher(');
  assert.match(watcher, /commandToken\(/, 'watcher 走统一的指令识别入口');
  assert.doesNotMatch(watcher, /startsWith\("\/"\)/, '不再只认整段文本以斜杠开头');
  assert.match(watcher, /openAttachSheet\(/, '仍然展开同一个加号面板');
});

test('补全斜杠保留已有文字，并同步去重键避免面板重开', () => {
  const insert = bodyOf(chat, 'private fun insertSlash(');
  assert.match(insert, /commandToken\(/, '按当前指令位置替换，不整段覆盖');
  assert.match(insert, /lastCommandQuery = /, '补完同步去重键');
  assert.match(insert, /setSelection\(/, '光标仍落到末尾');
});

test('面板带身份标签，命令搜索与异步目录只写回加号面板', () => {
  assert.match(panel, /val tag: String/, 'PanelConfig 带身份标签');
  assert.match(panel, /fun isOpen\(tag: String\)/, '按标签判断哪个面板开着');
  const open = bodyOf(chat, 'private fun openAttachSheet(');
  assert.match(open, /isOpen\("attach"\)/, '只在加号面板开着时同步搜索词');
  const fetch = bodyOf(chat, 'private fun fetchAttachCatalogs(');
  assert.equal((fetch.match(/isOpen\("attach"\)/g) || []).length, 2, '技能与指令两路回包都只写加号面板');
  const merge = bodyOf(chat, 'private fun mergeAttachGroups(');
  assert.match(merge, /isOpen\("attach"\)/, '合并分组也只写加号面板');
});
