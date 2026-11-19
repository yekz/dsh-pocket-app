// 结构守卫：产物快照/SSE 端点常量与各层接线不能被合并静默拆掉。
// 与 sessions-wiring.test.js 同款：端点是跨 artifacts/proxy/service/index 四处的接线，
// 缺一处就表现为「右侧抽屉产物区永远空」，而单测各自都绿——所以钉住源码。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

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
  assert.match(index, /artifactsHub\.touch\(event\)/, 'session/event 必须把事件传给中枢');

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
