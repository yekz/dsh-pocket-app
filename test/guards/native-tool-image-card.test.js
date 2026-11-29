// 工具行图片守卫（先红）：读取图片（read_image）读到的图必须直接画在工具行里。
// 数据面：history 的 tool/result 块带 images 引用；实时面：结果 content 里有 image 块。
// 字节仍按引用现取，不进历史响应；两处都不能退回「只显示一行路径文本」。

import test from 'node:test';
import assert from 'node:assert/strict';
import { nativeSource, readNative } from '../helpers/native-source.js';

const chat = nativeSource();
const chatView = readNative('NativeChatView.kt');
const card = readNative('ToolImageCard.kt');

/** 截出整个函数体：按花括号配对，抗住内部嵌套块。 */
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

test('历史与实时两条通路都把图片引用交给工具行', () => {
  const history = bodyOf(chatView, 'private fun addToolRow(');
  assert.match(history, /toolImageRefs\(b\.optJSONArray\("images"\)\)/, '历史块上的 images 要读');
  const live = bodyOf(chatView, 'private fun handleToolResult(');
  assert.match(live, /toolImageRefs\(message\?\.optJSONArray\("content"\)\)/, '实时结果的内容数组要读');
  const apply = bodyOf(chatView, 'private fun applyToolResult(');
  assert.match(chatView,
    /private fun applyToolResult\([\s\S]{0,420}?images: List<JSONObject> = emptyList\(\)/,
    '统一入口收图片引用');
});

test('图片引用判据与图片条同口径：type=image 或 image/* 的 type=file', () => {
  const refs = bodyOf(chatView, 'private fun toolImageRefs(');
  assert.match(refs, /optString\("type"\) == "image"/, '认 type=image');
  assert.match(refs, /startsWith\("image\/"\)/, '认 mediaType 为 image/* 的文件块');
  assert.match(refs, /optString\("attachmentId", ""\)/, '按 attachmentId 去重');
});

test('图片画在明细顶部、默认展开，不再只留一行路径文本', () => {
  const apply = bodyOf(chatView, 'private fun applyToolResult(');
  assert.match(apply, /images\.isNotEmpty\(\) -> \{[\s\S]{0,160}?renderToolImages\(row, images\)/, '有图先铺图，不落到通用 IO 卡');
  assert.match(apply, /if \(images\.isNotEmpty\(\)\)[\s\S]{0,220}?row\.userOpen = true/, '有图直接展开明细');
  const render = bodyOf(chatView, 'private fun renderToolImages(');
  assert.match(render, /ToolImageCard\.container\(/, '图片条容器来自 ToolImageCard');
  assert.match(render, /row\.detail\.addView\(box, 0,/, '图片插在明细最上方');
});

test('字节按引用现取、后台解码，缩略图与会话图片条共用缓存', () => {
  const render = bodyOf(chatView, 'private fun renderToolImages(');
  assert.match(render, /NativeAttachment\.fetch\(/, '字节按引用现取，不跟历史一起搬');
  assert.match(render, /decodeThumb\(/, '复用已有采样解码');
  assert.match(render, /Thread\(/, '解码不能在 UI 线程');
  assert.match(render, /sessionThumbs\[id\]/, '缩略图进会话缓存，图片条与工具行共用');
  assert.match(render, /session\.belongsTo\(/, '异步回调按会话过滤，换会话不画进新页');
});

test('版式与会话图片条同源：FIT_CENTER、按宽高比定宽、圆角一致', () => {
  assert.match(card, /ImageView\.ScaleType\.FIT_CENTER/, '不裁切，保留整张图');
  assert.match(card, /bitmap\.width[\s\S]{0,120}?bitmap\.height/, '按真实宽高比算宽度');
  assert.match(card, /Theme\.rounded\(palette\.inset, Theme\.dp\(activity, RADIUS_DP\)\.toFloat\(\)\)/, '底与圆角跟图片条一致');
});

test('自渲染图片卡撤掉通用 IO 卡，不给原始 JSON 信封留位置', () => {
  const apply = bodyOf(chatView, 'private fun applyToolResult(');
  assert.match(apply, /images\.isNotEmpty\(\) -> \{[\s\S]{0,240}?clearIoCard\(row\)/,
    '有图先撤掉流式攒下的输入输出卡');
  const clear = bodyOf(chatView, 'private fun clearIoCard(');
  assert.match(clear, /row\.ioCard\?\.let \{ row\.detail\.removeView\(it\) \}/, '撤掉卡容器');
  assert.match(clear, /row\.ioIn = null/, '清输入引用');
  assert.match(clear, /row\.ioOut = null/, '清输出引用');
  assert.doesNotMatch(clear, /addIoBlock/, '不新建任何卡');
});

test('点工具图直接开查看器：用这次工具结果的引用，不依赖会话图片条', () => {
  const render = bodyOf(chatView, 'private fun renderToolImages(');
  assert.match(render, /showSessionImage\(index, images\)/, '把工具自己的图片清单交给查看器');
  assert.doesNotMatch(render, /sessionImages\.indexOfFirst/, '不再依赖会话图片条里有没有这张');
  const show = bodyOf(chatView, 'private fun showSessionImage(');
  assert.match(show, /viewerRefs = refs/, '查看器记住这次的引用清单');
  assert.match(show, /refs\.isEmpty\(\)/, '空清单不开窗');
  assert.match(bodyOf(chatView, 'private fun selectSessionImage('), /viewerRefs\.size/, '翻页按当前清单越界');
  assert.match(bodyOf(chatView, 'private fun refreshSessionViewer('), /viewerRefs/, '换张按当前清单取字节');
  assert.match(bodyOf(chatView, 'private fun renderViewerStrip('), /viewerRefs/, '图片带按当前清单画');
});

test('宽图按可用宽度收口，高度同比缩小，不溢出消息区', () => {
  const params = bodyOf(card, 'fun params(');
  assert.match(params, /maxWidthPx/, '宽度有上限参数，不再按高度无限外推');
  assert.match(params, /aspect \* maxHeightPx > maxWidthPx/, '先判宽图是否顶破上限');
  assert.match(params, /widthPx = maxWidthPx/, '顶破时宽度收到上限');
  assert.match(params, /heightPx = \(widthPx \/ aspect\)/, '高度按同一比例缩小，不拉伸留白');
  const render = bodyOf(chatView, 'private fun renderToolImages(');
  assert.match(render, /MSG_PAD_H_DP/, '上限取自消息区左右内边距，不另造一个数字');
  assert.match(render, /ToolImageCard\.params\(activity, cached, index > 0, maxWidthPx\)/, '首帧占位按上限排版');
  assert.match(render, /ToolImageCard\.params\(activity, thumb, index > 0, maxWidthPx\)/, '异步换图后仍按上限排版');
});

test('子调用的图走统一工具卡入口，父行不重复画同一张', () => {
  const sub = bodyOf(chatView, 'private fun handleSubCall(');
  assert.match(sub, /applyToolResult\(\s*row, toolName/, '子调用结果走统一渲染入口');
  assert.match(sub, /toolImageRefs\(d\.optJSONArray\("content"\)\)/, '子结果里的 image 块交给图片卡');
  assert.doesNotMatch(sub, /target\.ioOut\?\.text = if \(err\)/, '不再只写原始信封文本');
  const live = bodyOf(chatView, 'private fun handleToolResult(');
  assert.match(live, /toolRows\?\.values[\s\S]{0,160}?isSubTool/, '父行按子行标记去重');
  assert.match(nativeSource(), /var imageIds: Set<String>/, 'Row 记住自己已认领的图片 id');
});
