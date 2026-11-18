// 附件注入 fetch：run 请求体追加 image/file part，历史/能力请求不动。
import test from 'node:test';
import assert from 'node:assert/strict';

import { injectAttachments, createAttachmentFetch } from '../app/src/attachment-fetch.js';

const runBody = (content) => ({ threadId: 't', messages: [{ id: '1', role: 'user', content }] });

test('图片 part 追加到最后一个 user 消息', () => {
  const body = runBody('看图');
  const out = injectAttachments(body, [{ type: 'image', mediaType: 'image/png', data: 'AAA', name: 'a.png' }]);
  assert.deepEqual(out.messages[0].content, [
    { type: 'text', text: '看图' },
    { type: 'image', mediaType: 'image/png', data: 'AAA', name: 'a.png' },
  ]);
  assert.deepEqual(body.messages[0].content, '看图', '不改原对象');
});

test('content 已是数组时追加', () => {
  const body = runBody([{ type: 'text', text: 'hi' }]);
  const out = injectAttachments(body, [{ type: 'image', data: 'BBB' }]);
  assert.equal(out.messages[0].content.length, 2);
  assert.equal(out.messages[0].content[1].mediaType, 'image/png', '缺省 mediaType');
});

test('文件 part 以 text 描述（含文件名/mediaType）', () => {
  const out = injectAttachments(runBody('x'), [{ type: 'file', data: 'FFFF', name: 'a.pdf', mediaType: 'application/pdf' }]);
  assert.match(out.messages[0].content[1].text, /a\.pdf/);
  assert.match(out.messages[0].content[1].text, /application\/pdf/);
});

test('pending 为空或缺 user 消息时原样返回', () => {
  assert.equal(injectAttachments('x', []), 'x');
  assert.equal(injectAttachments({ messages: [{ role: 'assistant', content: 'a' }] }, [{ type: 'image', data: 'A' }]).messages[0].content, 'a');
});

test('historyOnly 请求不注入', () => {
  const body = { ...runBody('x'), historyOnly: true };
  assert.equal(injectAttachments(body, [{ type: 'image', data: 'A' }]), body);
});

test('createAttachmentFetch 只在 run 路径注入，其它 URL 原样转发', async () => {
  const calls = [];
  const ipcFetch = async (url, init) => { calls.push({ url, body: init.body }); return new Response('ok'); };
  const pending = [{ type: 'image', data: 'AAA' }];
  let cleared = 0;
  const f = createAttachmentFetch(ipcFetch, () => pending, () => { cleared += 1; });
  await f('http://localhost/__dsh-pocket/agui/run', { method: 'POST', body: JSON.stringify(runBody('hi')) });
  await f('http://localhost/__dsh-pocket/agui/capabilities', { method: 'POST', body: JSON.stringify({ action: 'models.list' }) });
  const run = JSON.parse(calls[0].body);
  assert.equal(run.messages[0].content.length, 2);
  assert.deepEqual(JSON.parse(calls[1].body), { action: 'models.list' });
  assert.equal(cleared, 1, '只在 run 请求后清一次');
});
