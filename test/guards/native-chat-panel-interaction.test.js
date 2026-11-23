// 原生页两处交互守卫：内联面板铺满宽度 + 点外面关闭；用户手动展开的明细不被自动收起。
// 本仓无 JVM，Kotlin 行为靠 MuMu 真机验证；这里钉住「结构不被改回去」。
// 基准是 design/app-design/archive/native-chat/app.css（.model-panel 左右各 8px、行有简介与倍率）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const read = (p) => {
  try { return readFileSync(new URL(p, root), 'utf8'); } catch { return ''; }
};

/** 取一个 Kotlin 函数体：从签名行到下一个同缩进的 '    }' 或 '  }'。 */
const bodyOf = (source, signature) => {
  const start = source.indexOf(signature);
  if (start < 0) return '';
  const end = source.indexOf('\n  }', start);
  return end < 0 ? source.slice(start) : source.slice(start, end);
};

const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const chatView = nativeSource();

test('面板按挂载点宽度铺满，左右各留 8dp，不再按锚点宽度算', () => {
  const show = bodyOf(panel, 'fun show(anchor: View');
  assert.match(show, /root\.width/, '宽度必须按挂载点（聊天页）宽度算');
  assert.match(show, /Theme\.dp\(activity, 8f\)/, '左右留白必须是具名 8dp');
  // 按 anchor.width 算会让模型面板只有一颗 chip 那么宽，简介与倍率被挤没。
  assert.doesNotMatch(show, /maxOf\(anchor\.width/, '不得再按锚点宽度定面板宽度');
});

test('点面板以外的地方收起面板', () => {
  const show = bodyOf(panel, 'fun show(anchor: View');
  assert.match(show, /setOnClickListener \{ dismiss\(\) \}|setOnClickListener\s*\{\s*dismiss\(\)/, '拦截层点击必须调 dismiss()');
  assert.match(show, /MATCH_PARENT/, '拦截层必须铺满挂载点');
  assert.match(panel, /private var scrim: View\? = null/, '拦截层要有字段，dismiss 才能移除');
  const dismiss = bodyOf(panel, 'fun dismiss()');
  assert.match(dismiss, /scrim/, 'dismiss() 必须把拦截层一起移除');
});

test('用户手动展开的明细不会被自动收起', () => {
  assert.match(chatView, /var userOpen: Boolean = false/, 'Row 要有 userOpen 标记');
  const finish = bodyOf(chatView, 'private fun finishRow(row: Row)');
  assert.match(finish, /if \(!row\.userOpen\)/, '只有没被手动展开的行才自动收起明细');
});
