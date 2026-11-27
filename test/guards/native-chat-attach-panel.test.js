// 原生聊天页「加号面板按设计稿重做」守卫：拍照/媒体压缩/任意文件/斜杠指令行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const root = new URL('../../', import.meta.url);
const chatView = nativeSource();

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

test('注册拍照 contract 与 FileProvider', () => {
  assert.match(chatView, /ACTION_IMAGE_CAPTURE/, '注册系统拍照');
  assert.match(chatView, /FileProvider|content:\/\//, '相机文件用 FileProvider 共享');
  assert.match(chatView, /takePicture|photoUri|cameraUri/, '持有拍照 URI');
});

test('加号面板顶部是图片 / 拍照 / 文件三按钮，下面四类静态行保留', () => {
  const body = bodyOf(chatView, 'private fun openAttachSheet(');
  assert.match(body, /topActions\s*=\s*listOf\(/, '三个入口改为顶部按钮');
  assert.match(body, /"图片"/, '图片按钮');
  assert.match(body, /"拍照"/, '拍照按钮');
  assert.match(body, /"文件"/, '文件按钮');
  assert.match(body, /\/goal/, '目标 /goal 行');
  assert.match(body, /\/plan/, '计划 /plan 行');
  assert.doesNotMatch(body, /\/permission/, '权限命令已移到外部入口');
  assert.match(body, /\/compact/, '压缩 /compact 行');
  assert.match(body, /runHostCommand\("\/goal"\)/, '目标行直接执行 /goal');
  assert.match(body, /runHostCommand\("\/plan"\)/, '计划行直接执行 /plan');
  assert.match(body, /runHostCommand\("\/compact"\)/, '压缩行直接执行 /compact');
  assert.doesNotMatch(body, /insertSlash\("\/goal"\)/, '目标行不再填输入框');
  assert.doesNotMatch(body, /insertSlash\("\/plan"\)/, '计划行不再填输入框');
  assert.doesNotMatch(body, /insertSlash\("\/compact"\)/, '压缩行不再填输入框');
});

test('媒体行点击直接打开相册，不再切换原图/压缩', () => {
  const body = bodyOf(chatView, 'private fun openAttachSheet(');
  assert.match(body, /pickPhoto\?\.launch\("image\/\*"\)/, '媒体行直接选图');
  assert.doesNotMatch(body, /媒体已切到|attachOriginal = !/, '不再有原图/压缩切换');
});

test('任意文件选择保持可用，文本 mime 不被丢', () => {
  assert.match(chatView, /OpenDocument\(/, '任意文件仍走系统文件选择器');
  const read = bodyOf(chatView, 'private fun readImage(');
  assert.match(read, /image\//, '图片压缩路径仍只接收图片');
});

test('相册图片走系统多选 contract，回调收一批 URI', () => {
  const picker = chatView.slice(
    chatView.indexOf('private val pickPhoto'),
    chatView.indexOf('private val pickFile'),
  );
  assert.match(picker, /GetMultipleContents\(\)/, '相册换成系统多选');
  assert.doesNotMatch(picker, /ActivityResultContracts\.GetContent\(\)/, '不再走单选 contract');
  assert.match(picker, /\{\s*uris: List<Uri>\s*->\s*onPicked\(uris\)\s*\}/, '回调把整批 URI 交给 onPicked');
  assert.match(chatView, /private fun onPicked\(uris: List<Uri>\)/, '存在批量选图入口');
});

test('多选仍受每条消息 4 张上限约束，一次压缩后只刷新一次附件条', () => {
  const picked = bodyOf(chatView, 'private fun onPicked(uris: List<Uri>)');
  assert.match(picked, /MAX_ATTACHMENTS/, '上限仍来自具名常量');
  assert.match(picked, /\.take\(room\)/, '超出上限的图丢弃');
  assert.match(picked, /for \(uri in chosen\)/, '逐张读取压缩');
  assert.match(picked, /attachments\.addAll\(picked\)/, '整批写回附件列表');
  assert.match(picked, /renderAttachStrip\(\)/, '只刷新一次附件条');
});

test('加号面板带搜索框，过滤覆盖名称与描述并重算高度', () => {
  const body = bodyOf(chatView, 'private fun openAttachSheet(');
  assert.match(body, /searchHint = /, '面板要有搜索框');
  assert.match(body, /onQueryChanged = /, '搜索框要触发过滤');
  assert.match(chatView, /private fun filterAttachGroups\(/, '要有本地过滤入口');
  const filter = bodyOf(chatView, 'private fun filterAttachGroups(');
  assert.match(filter, /lowercase\(Locale\.ROOT\)/, '过滤要忽略大小写');
  assert.match(filter, /sub\.orEmpty\(\)/, '描述也要参与过滤');
  assert.match(filter, /updateGroups\(/, '过滤后要刷新列表');
});

test('加号面板拉 skills.list 生成技能分组，点行补全斜杠', () => {
  const body = chatView.slice(
    chatView.indexOf('private fun openAttachSheet('),
    chatView.indexOf('private fun mergeAttachGroups('),
  );
  assert.match(body, /"skills\.list"/, '要拉宿主技能目录');
  assert.match(body, /Group\("技能"/, '技能单独成组');
  assert.match(body, /insertSlash\(line\)/, '技能行点击补全为 /name');
  assert.match(body, /whenToUse/, '使用提示参与技能行描述');
});

test('输入斜杠自动展开加号面板，随输入过滤，点选补全输入框', () => {
  const watcher = bodyOf(chatView, 'private fun attachSlashWatcher(');
  assert.match(watcher, /openAttachSheet\(/, '斜杠输入不再另起命令弹层，直接展开加号面板');
  assert.doesNotMatch(watcher, /openCommandSheet\(/, '不再走独立命令弹层');
  assert.match(chatView, /private fun insertSlash\(/, '要有补全入口');
  const insert = bodyOf(chatView, 'private fun insertSlash(');
  assert.match(insert, /input\.setText\(/, '补全写回输入框');
  assert.match(insert, /setSelection\(/, '光标落到末尾');
});

test('拍照与添加文件仍按单张回传，共用批量压缩路径', () => {
  const picker = chatView.slice(
    chatView.indexOf('private val pickFile'),
    chatView.indexOf('private val takePicture'),
  );
  assert.match(picker, /\{\s*uri: Uri\?\s*->\s*onPicked\(uri\)\s*\}/, '文件仍按单张回传');
  const single = bodyOf(chatView, 'private fun onPicked(uri: Uri?)');
  assert.match(single, /onPicked\(listOf\(uri\)\)/, '单 URI 委托给批量入口');
});
