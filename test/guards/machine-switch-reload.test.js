// 切到另一台电脑时必须重新载入页面。
//
// 页面停在回环口（127.0.0.1:47821）时，「换线不重载」只对同一台电脑成立：
// 换线只是把中继的转发目标换成这台电脑的另一条线路，页面还是同一个后端。
// 换电脑则是换了一整套后端——会话目录、工作区、鉴权 cookie 全都不一样，
// 页面里的客户端实例仍属于上一台电脑，点它的会话只会开出一条空会话或半截白页
// （实测报 `conversation.input: sessions service unavailable`）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lib = readFileSync(new URL('../../app/src-tauri/src/lib.rs', import.meta.url), 'utf8');

function connectTo() {
  const at = lib.indexOf('pub(crate) fn connect_to(');
  assert.ok(at > 0, 'lib.rs 里要有 connect_to');
  const end = lib.indexOf('\nfn ', at + 10);
  return lib.slice(at, end > 0 ? end : at + 20000);
}

test('换电脑要导航，换线才不导航', () => {
  const fn = connectTo();
  assert.match(fn, /let same_machine = /, '要先判断是不是同一台电脑');
  assert.match(
    fn,
    /let must_reload = !page_on_relay\(app\) \|\| !same_machine;/,
    '换电脑（或页面不在回环口）都要载入页面',
  );
  assert.match(fn, /if must_reload \{/, '按这个判据分支');
});

test('换电脑时进度层要说清楚在重新载入', () => {
  const fn = connectTo();
  assert.match(
    fn,
    /重新载入页面|reload/,
    '界面要写「重新载入页面」，别让用户以为只是换线路',
  );
});

test('同一台电脑换线仍然不导航（正在跑的会话视图与草稿要留着）', () => {
  const fn = connectTo();
  assert.match(fn, /页面已在中继上，只换线路/, '同机换线还是走「只换线路」这条路');
});
