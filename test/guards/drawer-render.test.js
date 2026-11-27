// 守卫：抽屉的两条渲染链路（本机页 app/src/main.js、注入远程页
// app/src-tauri/src/lib.rs 的 REMOTE_FACADE_JS）都必须按「签名幂等 + 离屏构建 +
// 折叠局部切换 + 延迟持久化」重画；远程注入页的横滑要实时跟指；窄屏 client 的
// 导航观察者要并入 domScheduler。
//
// 为什么全是文本断言：注入脚本与 Tauri 页面都没有 DOM 测试运行环境，
// 这些是静态结构守卫，钉住「别再退回整表重建 / 同步写 / 全树 observer」。
// 复发记录见 docs/CHANGE_CHECKLIST-PITFALLS.md §3。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nativeSource } from '../helpers/native-source.js';

const read = (rel) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

const local = read('app/src/main.js');
const style = read('app/src/style.css');
const rust = read('app/src-tauri/src/lib.rs');
const overlay = read('client/mobile/MobileNavOverlay.tsx');

const block = (name) => {
  const m = rust.match(new RegExp(`const ${name}: &str = r#"([\\s\\S]*?)"#;`));
  assert.ok(m, `lib.rs 里找不到 ${name}`);
  return m[1].replace(/\\"/g, '"');
};
const facade = block('REMOTE_FACADE_JS');

// ---------- 本机页：签名幂等 ----------

test('本机页：抽屉重画先比签名，内容没变直接返回（覆盖所有调用方）', () => {
  assert.match(local, /function drawerSig\(\)/, '缺签名函数');
  assert.match(local, /let drawerSigCache = ''/, '缺签名缓存');
  // 早返回必须落在 renderDrawer 里：open 的二次刷新、pocket://sessions 推送、
  // #drawerRefresh 都过这道门，才不会 PITFALLS §3 复发。
  assert.match(local, /if \(sig === drawerSigCache && body\.firstChild\) return;/, '缺幂等早返回');
});

test('本机页：签名只取会改变画面的三样，别把每轮都变的 at 算进去', () => {
  const m = local.match(/function drawerSig\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(m, '找不到 drawerSig 函数体');
  const sigBody = m[1];
  assert.match(sigBody, /sessionsData\.servers/, '会话数据要进签名');
  assert.match(sigBody, /activeSession/, '当前会话高亮也影响画面');
  assert.match(sigBody, /foldedWs/, '折叠态影响画面');
  assert.doesNotMatch(sigBody, /JSON\.stringify\(\s*sessionsData\s*\)/, '整包 stringify 会把 at 带进来，只取 servers');
});

// ---------- 本机页：离屏构建 + 折叠局部切换 + 延迟持久化 ----------

test('本机页：离屏 fragment 一次挂载，不再往 live DOM 逐节点插入', () => {
  assert.match(local, /document\.createDocumentFragment\(\)/, '缺离屏 fragment');
  assert.match(local, /body\.replaceChildren\(frag\)/, '缺一次性替换');
  assert.doesNotMatch(local, /body\.replaceChildren\(\);/, '还在零参清空整表');
  assert.doesNotMatch(local, /body\.append\(group\)/, '组还挂在 live DOM 上会逐次重排');
});

test('本机页：折叠只切会话容器的 fold 类，不整表重建', () => {
  assert.match(local, /function toggleWsFold\(/, '缺折叠局部切换函数');
  assert.match(local, /list\.classList\.toggle\('fold', folded\)/, '折叠要切本地容器');
  assert.doesNotMatch(local, /if \(folded\) continue;/, '折叠时跳过建行就没法只切容器');
  assert.doesNotMatch(local, /saveFoldedWs\(\);\s*renderDrawer\(\);/, '折叠还在同步写 + 整表重建');
});

test('本机页：折叠持久化挪出点击路径，用定时器合并', () => {
  assert.match(local, /function scheduleSaveFoldedWs\(\)/, '缺延迟持久化调度');
  assert.match(local, /onclick: \(\) => toggleWsFold\(wsKey, head, list\)/, '折叠按钮要走局部切换');
});

// ---------- 本机页 CSS：合成层 + 折叠隐藏 ----------

test('本机页：抽屉单独提合成层，折叠容器能整块隐藏', () => {
  assert.match(style, /\.drawer\s*\{[^}]*will-change:\s*transform/, '.drawer 缺 will-change');
  assert.match(style, /\.drawer-sess\.fold\s*\{[^}]*display:\s*none/, '.drawer-sess.fold 缺 display:none');
});

// ---------- 注入远程页：与本机的对称改造 ----------

test('远程页：render 先比签名，内容没变直接返回', () => {
  assert.match(facade, /function pdSig\(\)/, '缺签名函数');
  assert.match(facade, /var pdSigCache = ''/, '缺签名缓存');
  assert.match(facade, /if \(sig === pdSigCache && list\.firstChild\) return;/, '缺幂等早返回');
});

test('远程页：离屏 fragment 一次挂载，不再整表清空重建', () => {
  assert.match(facade, /document\.createDocumentFragment\(\)/, '缺离屏 fragment');
  assert.match(facade, /list\.replaceChildren\(frag\)/, '缺一次性替换');
  assert.doesNotMatch(facade, /list\.textContent\s*=\s*''/, '还在用 textContent 清空');
});

test('远程页：折叠只切会话容器，不整表重建、持久化挪出点击路径', () => {
  assert.match(facade, /function scheduleSaveFold\(\)/, '缺延迟持久化调度');
  assert.doesNotMatch(facade, /saveFold\(\);\s*render\(\);/, '折叠还在同步写 + 整表重建');
  assert.doesNotMatch(facade, /if \(folded\) continue;/, '折叠时跳过建行就没法只切容器');
});

test('远程页：横滑拖动期把位移实时写进 transform，松手交还 CSS', () => {
  assert.match(facade, /function setDrag\(/, '缺实时位移函数');
  assert.match(facade, /drawer\.style\.transform/, '缺 transform 写入');
  assert.match(facade, /function clearDrag\(/, '松手要清掉内联 transform 交还 CSS');
});

// ---------- 窄屏 client：导航观察者并入 domScheduler ----------

test('窄屏导航：点按后的选中态观察改走 subscribeDom，不再自建全树 observer', () => {
  assert.match(overlay, /names:\s*\['aria-selected'/, 'armNav 没接入 subscribeDom 的属性订阅');
  assert.doesNotMatch(overlay, /navObserver\.observe\(/, '还在自建观察 drawer 全子树');
  assert.doesNotMatch(overlay, /attributeFilter:\s*\['aria-selected'\]/, '旧的专用 observer 字面量还在');
});

// ---------- 安卓原生右抽屉：产物区排在积分之上 ----------

test('原生右抽屉：产物区插在积分卡之前、纳入签名、文件名可点下载', () => {
  const view = read('app/src-tauri/android/native/RightDrawerView.kt');
  // 用户要求「显示到积分面板上面」：产物章节 addView 必须在积分章节之前。
  // B 版两块同级，积分由 creditsSection 统一构建（不再直接 body.addView(summary)）。
  const artifactsAt = view.indexOf('body.addView(artifactsSection');
  const creditsAt = view.indexOf('body.addView(creditsSection');
  assert.ok(artifactsAt > 0 && creditsAt > 0, '产物章节与积分章节都要追加到抽屉正文');
  assert.ok(artifactsAt < creditsAt, '产物章节必须排在积分章节之前');
  // 产物变化要触发重画：签名必须纳入产物内容，否则 2 秒一次的积分刷新会漏掉产物变更。
  const sig = view.slice(view.indexOf('val sig ='), view.indexOf('if (sig == signature) return'));
  assert.ok(/artifact/i.test(sig), '签名要纳入产物，否则产物变了不重画');
  // 产物行是 TextView 设点击 → 下载，不按 HTML 拼，也不引入新控件栈。
  assert.ok(/fun artifactRow\(/.test(view), '要有产物行构造函数');
  // 按函数体取，不用固定字符窗口：artifactRow 内加双色 Span 等逻辑会拉长正文，
  // 旧写法 /artifactRow[\s\S]{0,2000}setOnClickListener/ 会因此误报。
  const rowBody = view.match(/private fun artifactRow\([\s\S]*?\n  \}/)?.[0] ?? '';
  assert.ok(
    /setOnClickListener/.test(rowBody),
    '产物行点击要触发下载或预览',
  );
  assert.ok(/暂无产物/.test(view), '空态文案要有');
});

test('原生右抽屉 B 版双章节：去顶栏/关闭按钮，两块同级标题各带时间/计数', () => {
  const view = read('app/src-tauri/android/native/RightDrawerView.kt');
  // 旧顶栏（标题「积分」+ × + closeRightDrawer 点击）必须删除，关闭交给拖拽/返回键。
  // 只认 init 里那段独立的顶栏（后面紧跟 title.text = "积分"），别误伤 groupHead 的局部变量。
  assert.doesNotMatch(view, /val head = LinearLayout\(context\).*?title\.text = "积分"\s*head\.addView\(title\)/s, '旧的顶栏容器要删掉');
  assert.doesNotMatch(view, /close\.text = "×"/, '旧的 × 关闭按钮要删掉');
  assert.doesNotMatch(view, /head\.addView\(title\)/, '旧顶栏「积分」标题要删掉');
  // B 版：陶土短线 + 标题行（标题 / 时间 / 计数）+ 模块间淡线。
  assert.ok(/fun dash\(/.test(view), '要有陶土短线构造函数');
  assert.ok(/p\.clay/.test(view.slice(view.indexOf('fun dash('), view.indexOf('fun dash(') + 400)), '陶土短线用 clay 色');
  assert.ok(/fun sectionHead\(/.test(view), '要有章节标题行构造函数');
  assert.ok(/fun divider\(/.test(view), '要有模块间淡线构造函数');
  // 两块标题各自带时间：产物时间来自快照 at，积分时间来自积分 at。
  assert.ok(/artifactAt/.test(view), '产物模块要带自己的更新时间');
  assert.ok(/creditsAt/.test(view), '积分模块要带自己的更新时间');
  assert.ok(/fun clock\(/.test(view), '要有时间戳格式化函数');
});

// ---------- 离线兜底：故障写在横幅里，上次的列表继续画 ----------

test('离线兜底：三条抽屉链路都画故障横幅，都不再整块跳过列表', () => {
  const native = read('app/src-tauri/android/native/DrawerView.kt');
  assert.match(native, /private fun offlineBanner\(/, '原生抽屉缺离线横幅');
  assert.match(
    native,
    /server\.error\.takeIf \{ it\.isNotEmpty\(\) \} \?: "连不上这台电脑"/,
    '横幅要优先写具体故障，缺省才说连不上',
  );
  // 弱化口径：故障信息保留，视觉权重降到普通辅助文字，不再用红色告警块抢视线。
  assert.match(native, /Theme\.text\(context, 12f, p\.muted\)/, '原生横幅要用次级灰字');
  assert.match(native, /Theme\.rounded\(p\.current/, '原生横幅要用中性淡底，不要用故障红底');
  // 离线分支只画横幅，不得再 addGroup + return：缓存的工作区与会话要继续画。
  const branchStart = native.indexOf('if (!server.online && !pending) {');
  const branchEnd = native.indexOf('var rendered = 0', branchStart);
  assert.ok(branchStart > 0 && branchEnd > branchStart, '找不到 addServer 的离线分支');
  const offlineBranch = native.slice(branchStart, branchEnd);
  assert.doesNotMatch(offlineBranch, /return 0/, '离线分支不得提前 return 0');
  assert.doesNotMatch(offlineBranch, /addGroup\(group, p\)/, '离线分支不得提前收尾');

  assert.match(local, /class: 'drawer-err'/, '本机页缺离线横幅');
  assert.match(local, /const offline = !server\.online;/, '本机页要把离线状态单独取出来');
  assert.doesNotMatch(
    local,
    /if \(!server\.online \|\| workspaces\.length === 0\)/,
    '本机页不得再因离线整块跳过',
  );
  assert.match(style, /\.drawer-err\s*\{[^}]*color:\s*var\(--muted\)/, '本机页横幅要用次级灰字');
  assert.doesNotMatch(style, /\.drawer-err\s*\{[^}]*var\(--off\)/, '本机页横幅不得再用故障红');

  assert.match(facade, /'pd-err'/, '远程页缺离线横幅');
  assert.match(facade, /snap\.online === false/, '远程页要按快照的 online 判断离线');
  assert.match(rust, /\.pd-err\{[^}]*color:var\(--bar-dim\)/, '远程页横幅要用次级灰字');
  assert.match(rust, /\.pd-err\{[^}]*var\(--bar-current\)/, '远程页横幅要用中性淡底');
});

// ---------- 离线缓存：落盘 + 显式 stale + 灰显 ----------

test('离线缓存：成功一轮落盘、离线回填标 stale 并灰显', () => {
  const native = read('app/src-tauri/android/native/DrawerView.kt');
  const models = read('app/src-tauri/android/native/Models.kt');
  // 数据面：缓存要落盘、要能启动读回，离线回填要带上「何时读到的」。
  assert.match(rust, /sessions-cache\.json/, '缓存要落盘到 sessions-cache.json');
  assert.match(rust, /fn remember_workspaces\(/, '缺「一轮一记」的纯函数');
  assert.match(rust, /fn load_sessions_cache\(/, '启动要读回缓存');
  assert.match(rust, /fn write_sessions_cache\(/, '缓存变化要写盘');
  assert.match(rust, /staleAt/, '离线回填要带读到它的时间');
  // 渲染面：三条链路都按 stale 灰显，而不是只看 online。
  assert.match(style, /\.drawer-group\.stale[^{]*\{[^}]*opacity:/, '本机页要灰显离线缓存');
  assert.match(local, /server\.stale/, '本机页要用 stale 标记');
  assert.match(facade, /' stale'/, '远程页分组要带 stale 类');
  assert.match(rust, /\.pd-g\.stale[^{]*\{[^}]*opacity:/, '远程页要灰显离线缓存');
  assert.match(models, /val stale: Boolean = false/, '原生模型要接 stale');
  assert.match(models, /Json\.bool\(o, "stale"\)/, '原生解析要读 stale');
  assert.match(native, /STALE_ALPHA/, '原生抽屉要有灰显常量');
  assert.match(native, /server\.stale/, '原生抽屉要用 stale 标记');
});

// ---------- tailcat 多隧道：一机一口，按地址归属，杜绝串台 ----------

test('tailcat 多隧道：手机按地址持有多条隧道，Rust 只把回环口归给地址匹配的电脑', () => {
  const nb = read('app/src-tauri/src/native_bridge.rs');
  const line = read('app/src-tauri/src/line.rs');
  const bridge = read('app/src-tauri/android/native/TailcatBridge.kt');
  const shell = nativeSource();
  const relay = read('app/src-tauri/android/native/LineRelay.kt');
  // Rust：状态按地址存一批，纯函数只把口给地址匹配的那台。
  assert.match(line, /pub address: String/, '隧道状态要带 address 才能按机归属');
  assert.match(rust, /tailcat_states: Vec<line::TailcatState>/, 'AppState 要按机存多条隧道状态');
  assert.match(rust, /fn tailcat_state_for\(/, '缺按地址找自己隧道的纯函数');
  assert.match(rust, /fn merge_tailcat_states\(/, '缺按地址合并隧道状态的纯函数');
  assert.match(rust, /fn resolve_tailcat_base\(/, '缺按地址归属回环口的纯函数');
  assert.match(nb, /Vec<crate::line::TailcatState>/, '上报载荷要能一次带多条隧道状态');
  assert.match(nb, /merge_tailcat_states/, '上报要合并进共享状态');
  assert.match(nb, /"tailcatUrl": server\.tailcat_url\.as_str\(\)/, '中继载荷要带 tailcatUrl 供拨号');
  // Kotlin：一条隧道一台电脑，各占一个回环口；拨号按地址找隧道。
  assert.match(bridge, /LinkedHashMap<String, Tunnel>/, '隧道要按地址分桶');
  assert.match(bridge, /fun statuses\(\)/, '要一次上报所有隧道状态');
  assert.match(bridge, /fun dialTunnel\(addressText: String\)/, '拨号要按地址找隧道');
  assert.match(shell, /TailcatBridge\.statuses\(\)/, '上报要读所有隧道');
  assert.match(shell, /TailcatBridge\.isConnected/, 'bootstrap 要按地址去重');
  assert.match(shell, /for \(addr in pending\) TailcatBridge\.connect\(addr\)/, 'bootstrap 要给每台电脑建隧道');
  assert.match(relay, /TailcatBridge\.dialTunnel\(t\.tailcatUrl\)/, '中继拨号要用 tailcatUrl 而非机器 id');
});
