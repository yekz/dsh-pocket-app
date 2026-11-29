import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * 终端输出颜色守卫。
 * 判据来自真机样本：构建日志正文带 `\u001b[1m\u001b[32m` 这类 SGR 序列，
 * 聊天卡只把转义码当普通文字画出来，用户看到的是 `[1m[32m`。
 * 终端该把自己染成对应颜色：SGR 换色，非 SGR 的控制序列一律丢掉。
 * 本机 173 个会话里出现过的参数：0、1、31、32、33、92、94，以及带前导零的 01;33。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const native = join(root, 'app', 'src-tauri', 'android', 'native');

function read(name) {
  return readFileSync(join(native, name), 'utf8');
}

function bodyOf(text, signature) {
  const start = text.indexOf(signature);
  assert.ok(start >= 0, `找不到 ${signature}`);
  const end = text.indexOf('\n  }', start);
  assert.ok(end > start, `${signature} 没有结束`);
  return text.slice(start, end);
}

test('ANSI 渲染是独立纯函数模块，解析与绘制分开', () => {
  const ansi = read('AnsiText.kt');
  assert.match(ansi, /internal object AnsiText/, '要独立成对象，纯文本进、带颜色出');
  assert.match(ansi, /fun render\(\s*raw: String,\s*dark: Boolean,/, '渲染入口认原文与深浅主题');
  assert.match(ansi, /\): CharSequence \{/, '返回可直接塞进 TextView 的带色文本');
  assert.match(ansi, /\\u001b/, '入口认转义符');
  assert.match(ansi, /SpannableStringBuilder/, '颜色靠 span 上到原文上');
  assert.match(ansi, /ForegroundColorSpan/, 'SGR 颜色段要上前景色');
});

test('SGR 三种色号都认：基本色、亮色、256 与真彩', () => {
  const ansi = read('AnsiText.kt');
  assert.match(ansi, /in 30\.\.37/, '30-37 基本前景色');
  assert.match(ansi, /in 90\.\.97/, '90-97 亮色前景');
  assert.match(ansi, /== 38/, '38 扩展前景');
  assert.match(ansi, /== 48/, '48 扩展背景');
  assert.match(ansi, /5 ->/, '38;5;n 走 256 色');
  assert.match(ansi, /xterm\(/, '256 色按立方与灰阶公式算');
  assert.match(ansi, /2 ->/, '38;2;r;g;b 走真彩');
  assert.match(ansi, /Color\.rgb\(r\.coerceIn/, '真彩只夹取范围，不改原值');
  assert.match(ansi, /== 0/, '0 复位');
  assert.match(ansi, /== 1/, '1 粗体');
  assert.match(ansi, /StyleSpan/, '粗体与斜体上 Span');
  assert.match(ansi, /UnderlineSpan/, '下划线上 Span');
  // 前导零：样本里有 01;33，按整数解析才认得出是粗体黄字。
  assert.match(ansi, /toIntOrNull/, '参数按整数解析，前导零不能丢');
});

test('非 SGR 控制序列丢掉，不把转义字符画进正文', () => {
  const ansi = read('AnsiText.kt');
  assert.ok(ansi.includes("'['"), '认 CSI 起始方括号');
  assert.match(ansi, /']'|0x5d/, 'OSC 序列也要吞掉');
  assert.match(ansi, /dark/, '深色主题单独一套颜色，纸色与夜色都要能读');
});

test('终端结果块与工具输出都走 ANSI 渲染', () => {
  const view = read('NativeChatView.kt');
  const block = bodyOf(view, 'private fun ptyBodyBlock(');
  assert.match(block, /AnsiText\.render/, '终端正文块要上色');
  const tool = read('ChatToolText.kt');
  const output = bodyOf(tool, 'fun renderToolOutput(');
  assert.match(output, /AnsiText\./, '工具输出里有转义序列时也上色');
});

test('变暗按背景混合，不当普通字色', () => {
  const ansi = read('AnsiText.kt');
  assert.match(ansi, /code == 2 -> style = style\.copy\(dim = true\)/, 'ESC[2m 记为变暗');
  assert.match(ansi, /22 ->/, 'ESC[22m 取消变暗');
  assert.match(ansi, /fun blend\(/, '变暗靠往背景色混合，不是换一档灰');
  assert.match(ansi, /ink: Int = Color\.TRANSPARENT/, '渲染入口要拿到正文色');
  assert.match(ansi, /base: Int = Color\.TRANSPARENT/, '渲染入口要拿到块底色');
});

test('回行首、清行、移动光标按终端语义落在字符网格上', () => {
  const ansi = read('AnsiText.kt');
  assert.match(ansi, /private class Screen/, '要有一块字符网格：行、列、光标');
  assert.ok(ansi.includes("'\\r' ->"), '\\r 回行首，后写的字符盖掉前写的');
  assert.match(ansi, /fun put\(ch: Char, style: Style\)/, '写字符走光标位置');
  assert.match(ansi, /fun eraseLine\(/, '清了整行只留最后一版');
  assert.match(ansi, /fun eraseScreen\(/, '清了屏不把旧行留着');
  for (const key of ["'K' ->", "'J' ->", "'A' ->", "'B' ->", "'C' ->", "'D' ->", "'G' ->"]) {
    assert.ok(ansi.includes(key), `${key} 要按终端语义处理，不能当普通字符`);
  }
  assert.match(ansi, /MAX_ROWS/, '刷屏输出要有行数上限');
});
