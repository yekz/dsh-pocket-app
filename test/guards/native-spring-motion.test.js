// 输入区与内联面板开合共用弹簧动效。守卫钉住参数单一归属、取消与结束回调。
// 观感靠模拟器目视；这里只拦「动效接线被改回直切」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const read = (rel) => {
  const url = new URL(rel, root);
  return existsSync(url) ? readFileSync(url, 'utf8') : '';
};
const has = (source, pattern, message) => assert.ok(pattern.test(source), message);

const motion = read('app/src-tauri/android/native/SpringMotion.kt');
const panel = read('app/src-tauri/android/native/NativeInlinePanel.kt');
const chat = read('app/src-tauri/android/native/NativeChatView.kt');

/** 取整个函数体，按花括号配对，抗住内部嵌套块。 */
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

test('弹簧参数只有一个家，取消回调把 canceled 交给调用方', () => {
  has(motion, /internal object SpringMotion/, '共用弹簧参数文件必须存在');
  has(motion, /const val STIFFNESS = 340f/, '刚度只有一处定义');
  has(motion, /const val DAMPING = 0\.82f/, '阻尼只有一处定义');
  has(motion, /fun play\(/, '必须有共用的起弹入口');
  has(motion, /addEndListener/, '必须监听弹簧结束');
  has(motion, /onEnd\(canceled\)/, '取消要回给调用方，不能当成收起完成');
});

test('内联面板开合走弹簧，关闭动画结束才移除视图', () => {
  has(panel, /private var closing = false/, '关面板期间要有状态位');
  has(panel, /private var dismissSeq = 0/, '重开要作废上一轮结束回调');
  has(panel, /private var spring: SpringAnimation\? = null/, '持有在飞弹簧以便取消');
  has(panel, /private fun dismissNow\(\)/, 'show 之前要立即清旧面板');
  const show = bodyOf(panel, 'fun show(anchor: View');
  has(show, /dismissNow\(\)/, 'show 首行走立即清理，不播放关闭动画');
  has(show, /SpringMotion\.play\(/, 'show 必须从下方弹簧回到位');
  has(show, /isClickable = true/, '重开时恢复拦截层点击');
  const dismiss = bodyOf(panel, 'fun dismiss()');
  has(dismiss, /SpringMotion\.play\(/, 'dismiss 必须弹簧回落');
  has(dismiss, /if \(!canceled/, '取消的弹簧不能触发移除');
  has(dismiss, /isClickable = false/, '关闭动画期间拦截层不再吞点击');
  has(dismiss, /finishDismiss\(\)/, '结束回调移除视图');
  has(panel, /private fun finishDismiss\(\)/, '清理收口成单独函数');
  has(panel, /spring\?\.cancel\(\)/, '取消在飞弹簧');
});

test('输入框展开收起走弹簧，收起结束才隐藏输入框', () => {
  has(chat, /private var composerSeq = 0/, '重复展开收起要作废旧回调');
  has(chat, /composerSpring\?\.cancel\(\)/, '取消在飞弹簧');
  const expand = bodyOf(chat, 'private fun expandComposer(');
  has(expand, /SpringMotion\.play\(/, '展开要弹上来');
  has(expand, /composerSeq \+= 1/, '展开作废旧的收起回调');
  const collapse = bodyOf(chat, 'private fun collapseComposer(');
  has(collapse, /SpringMotion\.play\(/, '收起要弹下去');
  has(collapse, /composerSeq \+= 1/, '收起作废旧的展开回调');
  has(collapse, /input\.visibility = View\.GONE/, '结束回调里隐藏输入框');
  has(collapse, /if \(!canceled/, '取消的弹簧不能隐藏输入框');
});
