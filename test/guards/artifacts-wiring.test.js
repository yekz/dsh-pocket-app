// 结构守卫：产物快照/SSE 端点常量与各层接线不能被合并静默拆掉。
// 与 sessions-wiring.test.js 同款：端点是跨 artifacts/proxy/service/index 四处的接线，
// 缺一处就表现为「右侧抽屉产物区永远空」，而单测各自都绿——所以钉住源码。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

test('两个产物端点常量各只在 lib/artifacts.mjs 定义一次', () => {
  const artifacts = read('lib/artifacts.mjs');
  assert.match(artifacts, /export const ARTIFACTS_PATH = '\/__dsh-pocket\/artifacts'/);
  assert.match(artifacts, /export const ARTIFACTS_STREAM_PATH = '\/__dsh-pocket\/artifacts\/stream'/);
  // 连末尾引号一起数，避免 /artifacts 命中 /artifacts/stream 的子串。
  for (const literal of ["'/__dsh-pocket/artifacts'", "'/__dsh-pocket/artifacts/stream'"]) {
    const hits = artifacts.split(literal).length - 1;
    assert.equal(hits, 1, `${literal} 在 artifacts.mjs 里必须只定义一次（SSOT）`);
  }
});

test('proxy 从 artifacts.mjs import 两个常量并各有一条本地短路', () => {
  const proxy = read('lib/proxy.mjs');
  assert.match(proxy, /import \{[^}]*ARTIFACTS_PATH[^}]*\} from '\.\/artifacts\.mjs'/, 'proxy 必须 import ARTIFACTS_PATH');
  assert.match(proxy, /ARTIFACTS_STREAM_PATH/, 'proxy 必须 import ARTIFACTS_STREAM_PATH');
  assert.equal(proxy.includes("'/__dsh-pocket/artifacts'"), false, 'proxy 不许硬编码端点路径（SSOT）');
  assert.match(proxy, /artifacts\.handleRequest\(req, res\)/, 'proxy 必须把请求交给产物中枢');
  assert.match(proxy, /if \(artifacts\) \{/, 'proxy 必须有产物端点本地短路分支');
});

test('插件创建产物中枢、接进代理，并在 session/event 上 touch', () => {
  const index = read('lib/index.js');
  assert.match(index, /import \{[^}]*createArtifactsHub[^}]*\} from '\.\/artifacts\.mjs'/, 'index 必须 import 中枢工厂');
  assert.match(index, /createArtifactsHub\(\{/, 'index 必须真的创建中枢');
  assert.match(index, /artifacts: artifactsHub/, '中枢必须传给 createPocketService');
  assert.match(index, /syncBus\.request\(\{ kind: 'artifacts'/, 'session/event 必须经总线通知产物中枢');
  const artifacts = read('lib/artifacts.mjs');
  assert.match(artifacts, /function touchNow\(event\)/, '总线 immediate 要有即时重建入口');

  const service = read('lib/service.mjs');
  assert.match(service, /artifacts = null/, 'service 必须接收 artifacts 选项');
  assert.match(service, /\.\.\.\(artifacts \? \{ artifacts \} : \{\}\)/, 'service 必须把中枢透传给代理');
});

test('hub Snapshot/SSE 帧格式钉死：snapshot / patch / 20s ping', () => {
  const artifacts = read('lib/artifacts.mjs');
  assert.match(artifacts, /event: snapshot\\ndata: /, '首帧必须是 snapshot');
  assert.match(artifacts, /event: patch\\ndata: /, '变更帧必须是 patch');
  assert.match(artifacts, /: ping\\n\\n/, '必须有 ping 心跳');
  assert.match(artifacts, /HEARTBEAT_MS/, '心跳间隔必须用常量');
  assert.match(artifacts, /generatedAt/, '快照必须带 generatedAt');
});

test('空 session 时插件自己解析当前会话，per-machine SSE 才不会恒空', () => {
  const index = read('lib/index.js');
  assert.match(index, /resolveCurrentSession/, '无 session 参数时必须能解析当前会话');
  assert.match(index, /setCurrentSession/, 'session/event 必须把当前会话告诉产物源');
  assert.match(index, /sessionController/, '当前会话兜底来自 sessionController.list');
});

test('Rust 壳订阅、聚合与三路广播接线钉死（端点常量跨语言一致）', () => {
  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /const ARTIFACTS_PATH: &str = "\/__dsh-pocket\/artifacts";/);
  assert.match(rust, /const ARTIFACTS_STREAM_PATH: &str = "\/__dsh-pocket\/artifacts\/stream";/);
  assert.match(rust, /fn artifacts_signature/, '签名去掉 generatedAt 才不会恒变');
  assert.match(rust, /fn parse_artifacts_frames/, 'SSE 帧只取 snapshot/patch 的 data');
  assert.match(rust, /fn collect_artifacts/, '聚合是唯一取数出口');
  assert.match(rust, /fn recompute_artifacts/, '签名变更才广播');
  assert.match(rust, /fn spawn_artifacts_subscribers/, '每台机器一条 SSE 订阅');
  assert.match(rust, /fn stream_artifacts/, 'SSE 只读信号');
  // SSE 必须带 session，与 GET 的缓存 key 一致；否则 touch 只清空 key，
  // 带 ?session= 的 GET 永远命中旧快照，右栏恒 0 项。
  assert.match(rust, /fn artifacts_stream_url\(base: &str, pin: &str, session: &str\)/, 'SSE URL 要收 session');
  assert.match(rust, /artifacts_stream_url\(base, pin, session\)/, 'SSE 要带当前会话');
  assert.match(rust, /subscribe_artifacts\(s, b, base, pin, session, gen\)/, '订阅线程要传会话');
  assert.match(rust, /fn spawn_artifacts_subscribers[\s\S]{0,900}nav_target/, '订阅会话来自当前导航目标');
  assert.match(rust, /st\.nav_target = Some\(NavTarget \{[\s\S]{0,420}?artifacts_bus\.bump_gen\(\)/, '换会话要重连产物 SSE');
  assert.match(rust, /fn push_artifacts_snapshot/, '远程页立面补推');
  assert.match(rust, /push_event\(KIND_ARTIFACTS/, '原生抽屉走 push_event');
  assert.match(rust, /app\.emit\("pocket:\/\/artifacts"/, 'Tauri 事件面');
  assert.match(rust, /window\.__pocketArtifacts/, '立面 eval 面');
  assert.match(rust, /artifacts_snapshot/, 'AppState 缓存快照');
  assert.match(rust, /artifacts_bus/, 'AppState 订阅总线');
});

test('项目信息随产物快照落地：插件取数、Rust 透传、Kotlin 画在产物上方', () => {
  const project = read('lib/project.mjs');
  assert.match(project, /export function foldProject/, '纯折叠函数必须导出供测试');
  assert.match(project, /export function createProjectSource/, '宿主取数适配层必须导出');
  assert.match(project, /readWorkingDirectory/, '项目信息源必须认得 worktree 的真实 cwd');

  const artifacts = read('lib/artifacts.mjs');
  assert.match(artifacts, /loadProject/, 'hub 必须接项目信息取数回调');
  assert.match(artifacts, /artifacts, project \}/, '快照必须带 project 字段');
  assert.match(artifacts, /signatureOf[\s\S]{0,300}project/, '签名必须含 project，分支变化才推帧');

  const index = read('lib/index.js');
  assert.match(index, /createProjectSource/, 'index 必须创建项目信息源');
  assert.match(index, /observeProjectionValues[\s\S]{0,300}workingDirectory/, 'index 必须从宿主投影读真实工作目录');
  assert.match(index, /readWorkingDirectory,/, 'index 必须把工作目录读取器接进项目信息源');
  assert.match(index, /loadProject: /, '项目信息源必须接进 artifacts hub');

  const rust = read('app/src-tauri/src/lib.rs');
  assert.match(rust, /fn artifact_entry_json[\s\S]{0,900}entry\["project"\]/, 'Rust 行必须透传 project');

  const models = read('app/src-tauri/android/native/Models.kt');
  assert.match(models, /data class ProjectInfo/, 'Kotlin 必须有 ProjectInfo 模型');
  assert.match(models, /object ProjectParser/, 'Kotlin 必须有 ProjectParser');

  const drawer = read('app/src-tauri/android/native/RightDrawerView.kt');
  assert.match(drawer, /environmentSection\(/, '右抽屉必须画环境卡片');
  assert.ok(
    drawer.indexOf('environmentSection(cur)') < drawer.indexOf('artifactsSection(cur)'),
    '环境卡片必须画在会话产物上方',
  );
});

test('环境卡片长路径折行显示，值不压单行也不省略', () => {
  const drawer = read('app/src-tauri/android/native/RightDrawerView.kt');
  const start = drawer.indexOf('private fun envRow(');
  assert.ok(start >= 0, '右抽屉必须有 envRow');
  const row = drawer.slice(start, drawer.indexOf('\n  }', start));
  assert.doesNotMatch(row, /isSingleLine\s*=\s*true/, '长路径压成单行会被截断');
  assert.doesNotMatch(row, /ellipsize\s*=\s*TruncateAt/, '省略号会让工作目录看不全');
  assert.match(row, /gravity\s*=\s*Gravity\.TOP/, '折行后标签要贴第一行，不跟整块居中');
  assert.match(row, /LinearLayout\.LayoutParams\(0, LayoutParams\.WRAP_CONTENT, 1f\)/, '值要占满剩余宽度才能按抽屉宽度折行');
});

test('两节内容与章节标题左对齐：内容行不再自带左缩进', () => {
  const drawer = read('app/src-tauri/android/native/RightDrawerView.kt');
  for (const name of ['summary', 'groupHead', 'accountRow', 'note']) {
    const signature = `private fun ${name}(`;
    const start = drawer.indexOf(signature);
    assert.ok(start >= 0, `右抽屉必须有 ${name}`);
    const body = drawer.slice(start, drawer.indexOf('\n  }', start));
    assert.match(body, /setPadding\(0,/, `${name} 的左 padding 必须为 0，才能贴齐标题`);
    assert.doesNotMatch(body, /setPadding\(Theme\.dp\(context, 12f\)/, `${name} 不能再左缩进 12dp`);
    assert.match(body, /setPadding\(0,[\s\S]*?Theme\.dp\(context, 12f\)/, `${name} 要保留右 padding，内容不贴抽屉边`);
  }
});
