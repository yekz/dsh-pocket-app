// 右栏 Git 章节的原生接线守卫：项目信息解析、渲染顺序、预览 scope 与只读边界。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../../app/src-tauri/android/native/' + p, import.meta.url), 'utf8');
const view = read('RightDrawerView.kt');
const models = read('Models.kt');

test('项目信息解析 project.git 的 staged / changed 两组文件', () => {
  assert.match(models, /data class GitInfo\(/, 'Models.kt 要有 GitInfo');
  assert.match(models, /val git: GitInfo = GitInfo\(\)/, 'ProjectInfo 要带 git 字段');
  assert.match(models, /GitParser\.parse\(raw\.optJSONObject\("git"\)\)/, 'ProjectParser 要解析嵌套 git');
  assert.match(models, /"staged"/, '解析已暂存组');
  assert.match(models, /"changed"/, '解析变更组');
});

test('右栏在积分上方画 Git 章节，且两组文件都渲染', () => {
  assert.match(view, /private fun gitSection\(/, 'RightDrawerView 要有 Git 章节');
  assert.match(view, /sectionHead\("Git"/, '章节标题是 Git');
  assert.match(view, /已暂存/, '要画已暂存组');
  assert.match(view, /变更/, '要画变更组');
  const paint = view.slice(view.indexOf('private fun paint()'), view.indexOf('private fun refreshSectionTimes()'));
  const gitAt = paint.indexOf('gitSection(');
  const creditsAt = paint.indexOf('creditsSection(');
  assert.ok(gitAt > 0 && creditsAt > 0, 'paint 里两节都要挂');
  assert.ok(gitAt < creditsAt, 'Git 必须在积分上方');
});

test('点 Git 文件行带 gitScope 走 App 内预览，不触发任何 Git 写操作', () => {
  assert.match(view, /gitScope=staged/, '已暂存文件预览带 staged scope');
  assert.match(view, /gitScope=unstaged/, '变更文件预览带 unstaged scope');
  assert.match(view, /showArtifactPreview\(/, '走 App 内预览 WebView');
  assert.doesNotMatch(view, /git add|git commit|git checkout/, '右栏只读，不执行 Git 写命令');
});

test('插件侧接线：端点经 proxy 统一鉴权短路，预览按 gitScope 拼 diffUrl', () => {
  const index = readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8');
  const proxy = readFileSync(new URL('../../lib/proxy.mjs', import.meta.url), 'utf8');
  const artifacts = readFileSync(new URL('../../lib/artifacts.mjs', import.meta.url), 'utf8');
  assert.match(index, /createGitDiffEndpoint/, '插件创建 Git diff 端点');
  assert.match(index, /gitDiff,/, '端点交给 service 组装');
  assert.match(proxy, /gitDiff\(req, res\)/, 'proxy 短路转交 handler');
  assert.match(proxy, /gitDiffPath === GIT_DIFF_PATH/, '短路按唯一端点常量匹配');
  assert.match(artifacts, /gitScope === 'staged' \|\| gitScope === 'unstaged'/, '预览只认两个 scope');
});

test('Git 内容进重画签名，状态变化才重画', () => {
  const paint = view.slice(view.indexOf('private fun paint()'), view.indexOf('private fun refreshSectionTimes()'));
  assert.match(paint, /git\.staged/, '签名要含已暂存列表');
  assert.match(paint, /git\.changed/, '签名要含变更列表');
});
