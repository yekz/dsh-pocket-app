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
  assert.match(models, /additions = raw\.optInt\("additions"/, '解析增删行数的新增');
  assert.match(models, /deletions = raw\.optInt\("deletions"/, '解析增删行数的删除');
});

test('右栏首块画环境卡片，本地变更在末行且可展开两组文件', () => {
  assert.match(view, /private fun environmentSection\(/, 'RightDrawerView 要有环境卡片');
  assert.match(view, /sectionHead\("环境"/, '章节标题是环境');
  assert.match(view, /envRow\("机器"/, '第一行画当前连接的机器');
  assert.match(view, /envRow\("模式"/, '第二行画模式');
  assert.match(view, /envRow\("项目"/, '画项目');
  assert.match(view, /envRow\("分支"/, '画分支');
  assert.match(view, /changeLabel\.text = "本地变更"/, '末行画本地变更');
  assert.match(view, /changesExpanded = !changesExpanded/, '本地变更可展开收起');
  assert.match(view, /已暂存/, '展开后画已暂存组');
  assert.match(view, /变更/, '展开后画变更组');
  const paint = view.slice(view.indexOf('private fun paint()'), view.indexOf('private fun refreshSectionTimes()'));
  const envAt = paint.indexOf('environmentSection(');
  const artifactsAt = paint.indexOf('artifactsSection(');
  const creditsAt = paint.indexOf('creditsSection(');
  assert.ok(envAt > 0 && artifactsAt > 0 && creditsAt > 0, 'paint 里三节都要挂');
  assert.ok(envAt < artifactsAt && artifactsAt < creditsAt, '环境在产物上方，积分在最后');
});

test('点 Git 文件行带 gitScope 走原生查看器，不触发任何 Git 写操作', () => {
  assert.match(view, /val scope = if \(staged\) "staged" else "unstaged"/, '已暂存 / 变更二选一');
  assert.match(view, /shell\.openArtifact\(display, abs, scope, "", "", ""\)/, 'scope 进原生统一入口');
  assert.doesNotMatch(view, /ARTIFACT_PREVIEW_PATH|gitScope=|diffUrl|showArtifactPreview/, '不再拼 HTML 预览 URL');
  assert.doesNotMatch(view, /git add|git commit|git checkout/, '右栏只读，不执行 Git 写命令');
});

test('插件侧接线：端点经 proxy 统一鉴权短路，diff 端点只认两个 scope', () => {
  const index = readFileSync(new URL('../../lib/index.js', import.meta.url), 'utf8');
  const proxy = readFileSync(new URL('../../lib/proxy.mjs', import.meta.url), 'utf8');
  const gitDiffSrc = readFileSync(new URL('../../lib/git-diff.mjs', import.meta.url), 'utf8');
  assert.match(index, /createGitDiffEndpoint/, '插件创建 Git diff 端点');
  assert.match(index, /gitDiff,/, '端点交给 service 组装');
  assert.match(proxy, /gitDiff\(req, res\)/, 'proxy 短路转交 handler');
  assert.match(proxy, /gitDiffPath === GIT_DIFF_PATH/, '短路按唯一端点常量匹配');
  assert.match(gitDiffSrc, /const SCOPES = new Set\(\['staged', 'unstaged'\]\)/, 'diff 端点只认两个 scope');
  assert.match(gitDiffSrc, /!SCOPES\.has\(scope\)/, '越界 scope 被拒');
});

test('Git 内容进重画签名，状态变化才重画', () => {
  const paint = view.slice(view.indexOf('private fun paint()'), view.indexOf('private fun refreshSectionTimes()'));
  assert.match(paint, /git\.staged/, '签名要含已暂存列表');
  assert.match(paint, /git\.changed/, '签名要含变更列表');
});
