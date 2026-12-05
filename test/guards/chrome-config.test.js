// chrome-config 守卫：结构、覆盖率、生成物一致性、权限作用域。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { generate } from '../../tools/generate-chrome-config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CONFIG_PATH = resolve(ROOT, 'app/shell/chrome-config.json');
const KT_PATH = resolve(ROOT, 'app/src-tauri/android/native/ChromeConfig.kt');
const RS_PATH = resolve(ROOT, 'app/src-tauri/src/shell_config.rs');

const PROFILES = ['phone', 'wide-phone', 'tablet', 'desktop'];
const COMPONENTS = ['rail', 'leftDrawer', 'rightDrawer', 'remoteRightSidebar', 'topBar', 'footBar', 'liveCapsule', 'livePanel', 'openProgressOverlay', 'settings', 'splitOverview', 'drawerFooter', 'webviewStage', 'splitCellPool', 'navAuthority', 'sseSubscriber', 'foregroundService', 'scanSurface', 'attachmentSurface', 'downloadSurface', 'crashLogSurface', 'permissionSurface'];
const RUNTIME_COMPONENTS = ['webviewStage', 'splitCellPool', 'navAuthority', 'sseSubscriber', 'foregroundService', 'scanSurface', 'attachmentSurface', 'downloadSurface', 'crashLogSurface', 'permissionSurface'];
const RESOLVER_KEYS = ['signalPriority', 'combinator', 'fallback', 'hysteresisMs'];
const TRANSITION_PHASES = ['keep', 'close', 'reset'];
const DOMAINS = ['sessions', 'status', 'live', 'artifacts', 'credits', 'nav', 'layout', 'servers', 'update'];
const SETTINGS_DOMAINS = ['appLocal:orientation', 'nativeLocal:cacheFiles', 'nativeLocal:clipboard', 'nativeLocal:crashLog', 'nativeLocal:keepAlive', 'nativeLocal:mediaPicker', 'nativeLocal:systemPermission', 'rust:artifacts', 'rust:nativeLog', 'rust:servers', 'rust:settings.notifyPrefs', 'rust:settings.themeColor', 'rust:settings.viewMode', 'rust:update_info'];
const SETTING_IDS = ['server.manager', 'view.mode', 'notification.preference', 'notification.systemPermission', 'cache.clear', 'theme.color', 'update.check', 'scan.addServer', 'media.pick', 'file.download', 'log.diagnostic', 'crash.record', 'screen.orientation', 'keepAlive.service', 'clipboard.write'];
const BEHAVIOR_KEYS = ['present', 'initialOpen', 'closeOnSessionPick', 'layout', 'entryPoint', 'width', 'visibleWhen', 'mutuallyExclusiveWith'];
const DATA_KEYS = ['dependsOn', 'fields', 'source'];
const SETTING_KEYS = ['class', 'requiredCapability', 'runtimePermission', 'permissionPolicy', 'dataDomain', 'uiEntrypoint', 'present'];
const ANDROID_PROFILES = ['phone', 'wide-phone', 'tablet'];
const ANDROID_ONLY_PERMISSIONS = ['POST_NOTIFICATIONS', 'CAMERA', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_DATA_SYNC'];
const DESKTOP_CAPABILITIES = ['tauri:dialog', 'tauri:fs'];

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
const kt = readFileSync(KT_PATH, 'utf8');
const rs = readFileSync(RS_PATH, 'utf8');

const hasKeys = (obj, keys, label) => {
  for (const key of keys) {
    assert.ok(Object.prototype.hasOwnProperty.call(obj, key), label + ' 缺字段 ' + key);
  }
};

const upper = id => id.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
const ktString = value => '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const rsString = value => '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const ktBool = value => value ? 'true' : 'false';
const ktList = list => list.length === 0 ? 'emptyList<String>()' : 'listOf(' + list.map(ktString).join(', ') + ')';
const includesAll = (haystack, needles, label) => {
  for (const needle of needles) {
    assert.ok(haystack.indexOf(needle) !== -1, label + ' 缺 ' + needle);
  }
};

// 从生成物里抠出一条 Kotlin 常量或 val 的字面量，逐字段比对 JSON。
const ktDecl = (name) => {
  const at = kt.indexOf(' ' + name + ':');
  const atVal = kt.indexOf(' ' + name + ' ');
  const pos = at === -1 ? atVal : (atVal === -1 ? at : Math.min(at, atVal));
  assert.ok(pos !== -1, 'ChromeConfig.kt 缺 ' + name);
  const eq = kt.indexOf('=', pos);
  assert.ok(eq !== -1, name + ' 无赋值');
  const nl = kt.indexOf('\n', eq);
  return kt.slice(eq + 1, nl === -1 ? kt.length : nl).trim();
};

test('JSON 顶层结构与四 profile / 十二组件 / 九数据域 / 十四设置域 / 十五设置项齐全', () => {
  assert.equal(config.schemaVersion, 1);
  hasKeys(config, ['profiles', 'components', 'dataDomains', 'settingsDomains', 'settingsItems'], '顶层');
  assert.deepEqual(Object.keys(config.profiles).sort(), [...PROFILES].sort());
  assert.deepEqual(Object.keys(config.components).sort(), [...COMPONENTS].sort());
  assert.deepEqual(Object.keys(config.dataDomains).sort(), [...DOMAINS].sort());
  assert.deepEqual(Object.keys(config.settingsDomains).sort(), [...SETTINGS_DOMAINS].sort());
  assert.deepEqual(Object.keys(config.settingsItems).sort(), [...SETTING_IDS].sort());
});

test('每 profile 每组件具备全部八项行为；关键 profile 取值固定', () => {
  for (const component of COMPONENTS) {
    const item = config.components[component];
    assert.deepEqual(Object.keys(item.profiles).sort(), [...PROFILES].sort(), component + ' 的 profile 覆盖');
    for (const profile of PROFILES) {
      hasKeys(item.profiles[profile], BEHAVIOR_KEYS, component + '.' + profile);
      const b = item.profiles[profile];
      assert.equal(typeof b.present, 'boolean');
      assert.equal(typeof b.initialOpen, 'boolean');
      assert.equal(typeof b.closeOnSessionPick, 'boolean');
      assert.ok(b.layout === null || b.layout === 'push' || b.layout === 'overlay');
      assert.ok(['footBar', 'summaryStrip', 'topBar', 'none'].includes(b.entryPoint));
      assert.ok(typeof b.width === 'object' && b.width !== null);
      assert.ok(b.visibleWhen === null || typeof b.visibleWhen === 'object');
      assert.ok(Array.isArray(b.mutuallyExclusiveWith));
    }
  }
  const left = config.components.leftDrawer.profiles;
  assert.equal(left.phone.initialOpen, false);
  assert.equal(left['wide-phone'].initialOpen, true);
  assert.equal(left.tablet.initialOpen, true);
  assert.equal(left.desktop.initialOpen, true);
  assert.equal(left.phone.closeOnSessionPick, true);
  assert.equal(left['wide-phone'].closeOnSessionPick, false);
  assert.equal(left.tablet.closeOnSessionPick, false);
  assert.equal(left.desktop.closeOnSessionPick, false);
  assert.equal(config.components.rail.profiles.desktop.present, true);
  assert.equal(config.components.rightDrawer.profiles.desktop.present, false);
  assert.equal(config.components.splitOverview.profiles.desktop.present, true);
  assert.equal(config.components.liveCapsule.profiles.desktop.entryPoint, 'footBar');
  assert.equal(config.components.liveCapsule.profiles.phone.entryPoint, 'summaryStrip');
});

test('每组件有 projection data 声明，依赖域都存在于 dataDomains', () => {
  for (const component of COMPONENTS) {
    const data = config.components[component].data;
    hasKeys(data, DATA_KEYS, component + '.data');
    assert.deepEqual(Object.keys(data).sort(), [...DATA_KEYS].sort(), component + '.data 只允许投影索引三字段');
    for (const domain of data.dependsOn) {
      assert.ok(config.dataDomains[domain], component + ' 依赖未知数据域 ' + domain);
    }
    assert.ok(data.fields.length > 0, component + ' 的 data.fields 为空');
    hasKeys(data.source, ['type'], component + '.data.source');
  }
});

const IMPL_KEYS = ['rustFields', 'writePoints', 'persists', 'refreshTasks', 'rustDomain', 'refresh', 'events', 'readCommands'];

test('data 只保留投影索引，不含实现细节字段', () => {
  for (const domain of DOMAINS) {
    const d = config.dataDomains[domain];
    hasKeys(d, ['dependsOn', 'fields', 'source'], domain);
    assert.deepEqual(Object.keys(d).sort(), ['dependsOn', 'fields', 'source'], domain + ' 只允许投影索引三字段');
    for (const k of IMPL_KEYS) assert.ok(!(k in d), domain + ' 仍含实现字段 ' + k);
  }
  for (const [name, d] of Object.entries(config.dataDomains)) {
    for (const k of IMPL_KEYS) assert.ok(!(k in d), name + ' 仍含实现字段 ' + k);
  }
  for (const [name, d] of Object.entries(config.components)) {
    for (const k of IMPL_KEYS) assert.ok(!(k in d.data), name + '.data 仍含实现字段 ' + k);
  }
  for (const [name, d] of Object.entries(config.settingsDomains)) {
    hasKeys(d, ['status', 'dependsOn', 'fields', 'source'], name);
    assert.ok(['current', 'planned'].includes(d.status), name + ' 的 status 非法');
    for (const k of IMPL_KEYS) assert.ok(!(k in d), name + ' 仍含实现字段 ' + k);
  }
});

test('十五设置项具备 class/requiredCapability/dataDomain 等七字段，权限作用域正确', () => {
  for (const id of SETTING_IDS) {
    const s = config.settingsItems[id];
    hasKeys(s, SETTING_KEYS, id);
    assert.ok(['A', 'B', 'C'].includes(s.class), id + ' 分类非法');
    assert.ok(s.requiredCapability.length > 0, id + ' 缺 requiredCapability');
    assert.ok(s.dataDomain.length > 0, id + ' 缺 dataDomain');
    assert.ok(['required', 'optional', 'notRequired'].includes(s.permissionPolicy));
    for (const key of ['runtimePermission', 'uiEntrypoint', 'present']) {
      assert.deepEqual(Object.keys(s[key]).sort(), [...PROFILES].sort(), id + '.' + key + ' 的 profile 覆盖');
    }
    for (const profile of ANDROID_PROFILES) {
      const perm = s.runtimePermission[profile];
      assert.ok(perm === null || Array.isArray(perm));
      for (const p of perm || []) {
        assert.ok(p.indexOf('tauri:') !== 0, id + ' Android 不应声明 Tauri 能力 ' + p);
      }
    }
    for (const p of s.runtimePermission.desktop || []) {
      assert.ok(DESKTOP_CAPABILITIES.includes(p), id + ' 桌面只允许 tauri:dialog/tauri:fs，实得 ' + p);
    }
    for (const p of Object.values(s.runtimePermission).flat().filter(Boolean)) {
      if (ANDROID_ONLY_PERMISSIONS.includes(p)) {
        assert.notEqual(s.runtimePermission.desktop && s.runtimePermission.desktop.includes(p), true, id + ' ' + p + ' 不应出现在桌面');
      }
    }
  }
  assert.equal(config.settingsItems['theme.color'].class, 'C');
  assert.equal(config.settingsItems['theme.color'].dataDomain, 'rust:settings.themeColor');
  assert.equal(config.settingsItems['notification.preference'].class, 'A');
  assert.equal(config.settingsItems['notification.preference'].dataDomain, 'rust:settings.notifyPrefs');
  assert.equal(config.settingsItems['clipboard.write'].class, 'A');
  assert.equal(config.settingsItems['media.pick'].class, 'A');
  assert.deepEqual(config.settingsItems['media.pick'].runtimePermission.desktop, ['tauri:dialog', 'tauri:fs']);
});

test('桌面不画 Android 专属设置项', () => {
  for (const id of ['notification.systemPermission', 'cache.clear', 'screen.orientation', 'keepAlive.service']) {
    assert.equal(config.settingsItems[id].present.desktop, false, id + ' 桌面不应 present');
  }
});

test('生成物与 JSON 逐字段一致：重新生成的内容与磁盘文件逐字节相等', () => {
  const generated = generate(config);
  assert.equal(kt, generated.kt, 'ChromeConfig.kt 与 JSON 不一致，请重新生成');
  assert.equal(rs, generated.rs, 'shell_config.rs 与 JSON 不一致，请重新生成');
});

test('Kotlin 生成物逐字段等于 JSON：4 profile × 12 组件行为、data、15 设置项', () => {
  for (const component of COMPONENTS) {
    for (const profile of PROFILES) {
      const b = config.components[component].profiles[profile];
      const prefix = 'BEHAVIOR_' + upper(profile) + '_' + upper(component);
      assert.equal(ktDecl(prefix + '_PRESENT'), ktBool(b.present));
      assert.equal(ktDecl(prefix + '_INITIAL_OPEN'), ktBool(b.initialOpen));
      assert.equal(ktDecl(prefix + '_CLOSE_ON_SESSION_PICK'), ktBool(b.closeOnSessionPick));
      assert.equal(ktDecl(prefix + '_LAYOUT'), b.layout === null ? 'null' : ktString(b.layout));
      assert.equal(ktDecl(prefix + '_ENTRY_POINT'), ktString(b.entryPoint));
      assert.equal(ktDecl(prefix + '_VISIBLE_WHEN'), b.visibleWhen === null ? 'null' : ktString(JSON.stringify(b.visibleWhen)));
      assert.equal(ktDecl(prefix + '_WIDTH'), ktString(JSON.stringify(b.width)));
      assert.equal(ktDecl(prefix + '_MUTUALLY_EXCLUSIVE_WITH'), ktList(b.mutuallyExclusiveWith));
    }
    const d = config.components[component].data;
    const prefix = 'DATA_' + upper(component);
    assert.equal(ktDecl(prefix + '_DEPENDS_ON'), ktList(d.dependsOn));
    assert.equal(ktDecl(prefix + '_FIELDS'), ktList(d.fields));
    assert.equal(ktDecl(prefix + '_SOURCE'), ktString(JSON.stringify(d.source)));
  }
  for (const id of SETTING_IDS) {
    const s = config.settingsItems[id];
    const prefix = 'SETTING_' + upper(id);
    assert.equal(ktDecl(prefix + '_CLASS'), ktString(s.class));
    assert.equal(ktDecl(prefix + '_CAPABILITY'), ktString(s.requiredCapability));
    assert.equal(ktDecl(prefix + '_PERMISSION_POLICY'), ktString(s.permissionPolicy));
    assert.equal(ktDecl(prefix + '_DATA_DOMAIN'), ktString(s.dataDomain));
    for (const profile of PROFILES) {
      const perm = s.runtimePermission[profile];
      assert.equal(ktDecl(prefix + '_' + upper('PERMISSION_' + profile)), perm === null ? 'emptyList<String>()' : ktList(perm));
      assert.equal(ktDecl(prefix + '_' + upper('ENTRYPOINT_' + profile)), s.uiEntrypoint[profile] === null ? 'null' : ktString(s.uiEntrypoint[profile]));
      assert.equal(ktDecl(prefix + '_' + upper('PRESENT_' + profile)), ktBool(s.present[profile]));
    }
  }
});

test('Rust 生成物逐字段等于 JSON：事件名 / 命令名 / 数据域名 / profile / 组件 / 设置项常量', () => {
  const eventNames = new Set();
  const commandNames = new Set();
  for (const component of Object.values(config.components)) {
    const source = component.data.source;
    for (const name of source.names || []) {
      (source.type === 'command' ? commandNames : eventNames).add(name);
    }
    for (const name of source.events || []) eventNames.add(name);
    for (const name of source.commands || []) commandNames.add(name);
  }
  for (const domain of Object.values(config.dataDomains)) {
    for (const name of domain.source.events || []) eventNames.add(name);
    for (const name of domain.source.commands || []) commandNames.add(name);
  }
  const expectConst = (name, value) => {
    assert.ok(rs.indexOf('pub const ' + name + ': &str = ' + rsString(value) + ';') !== -1, 'shell_config.rs 缺常量 ' + name);
  };
  for (const name of eventNames) expectConst('KIND_' + upper(name), name);
  for (const name of commandNames) expectConst('METHOD_' + upper(name), name);
  for (const name of DOMAINS) expectConst('DOMAIN_' + upper(name), name);
  for (const name of PROFILES) expectConst('PROFILE_' + upper(name), name);
  for (const name of COMPONENTS) expectConst('COMPONENT_' + upper(name), name);
  for (const name of SETTING_IDS) expectConst('ITEM_' + upper(name), name);
});

test('生成物头部含禁手改纪律', () => {
  includesAll(kt, ['生成物，禁手改', 'app/shell/chrome-config.json', 'node tools/generate-chrome-config.mjs', 'GeneratedContracts.kt'], 'ChromeConfig.kt 头部');
  includesAll(rs, ['生成物，禁手改', 'app/shell/chrome-config.json', 'node tools/generate-chrome-config.mjs', 'GeneratedContracts.kt'], 'shell_config.rs 头部');
});

test('Kotlin 生成物的 map key 是合法字面量，不含解构残留', () => {
  // 曾经 kotlinMap 把已格式化字符串当 [k,v] 解构，生成 ".\"\" to p"，
  // 桌面测试与守卫全绿但 Android Kotlin 编译失败。这里静态钉住。
  assert.ok(!/"\\""\s+to\s+/.test(kt), 'ChromeConfig.kt 出现 "\\"" to 解构残留');
  for (const profile of PROFILES) {
    assert.ok(kt.indexOf(ktString(profile) + ' to ') !== -1, 'Kotlin map 缺合法 profile key ' + profile);
  }
});


const MAIN_JS = readFileSync(resolve(ROOT, 'app/src/main.js'), 'utf8');
const DRAWER_KT = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/DrawerView.kt'), 'utf8');
const NATIVE_STORE_KT = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeStateStore.kt'), 'utf8');
const SHELL_API_RS = readFileSync(resolve(ROOT, 'app/src-tauri/src/shell_api.rs'), 'utf8');
const S7_METHODS = ['permission.query', 'permission.request', 'permission.openSystemSettings', 'clipboard.write', 'media.pick'];

test('capabilities 四 profile 齐全且含 S7 方法，生成物同步暴露', () => {
  hasKeys(config, ['capabilities'], '顶层');
  assert.deepEqual(Object.keys(config.capabilities).sort(), [...PROFILES].sort(), 'capabilities 的 profile 覆盖');
  for (const profile of PROFILES) {
    const list = config.capabilities[profile];
    assert.ok(Array.isArray(list) && list.length > 0, profile + ' 的 capabilities 为空');
    for (const m of S7_METHODS) assert.ok(list.includes(m), profile + ' 缺 S7 方法 ' + m);
  }
  includesAll(kt, ['CAPABILITY_PROFILES', 'fun allows(', 'clipboard.write', 'media.pick'], 'ChromeConfig.kt capabilities');
  includesAll(rs, ['pub mod capability', 'for_profile', 'clipboard.write', 'media.pick'], 'shell_config.rs capabilities');
});

test('消费端 main.js 从配置读 profile 行为，无硬编码 isDesktop 分支', () => {
  includesAll(MAIN_JS, [
    'chrome-config.json',
    'resolveProfile',
    '.initialOpen',
    '.closeOnSessionPick',
    'app_platform',
  ], 'main.js 配置消费');
  assert.ok(!MAIN_JS.includes('if (!isDesktop)') && !MAIN_JS.includes('if (isDesktop)'), 'main.js 仍用 isDesktop 二分硬编码');
  assert.ok(!MAIN_JS.includes('getInitialOpen: () => true'), 'main.js 仍硬编码 getInitialOpen=true');
});

test('消费端 Android 从 ChromeConfig 读抽屉行为，无硬编码反例', () => {
  includesAll(DRAWER_KT, ['ChromeConfig', 'closeDrawerIfConfigured', 'closeOnSessionPick'], 'DrawerView.kt 配置消费');
  const configuredCloses = (DRAWER_KT.match(/closeDrawerIfConfigured\(\)/g) || []).length;
  assert.ok(configuredCloses >= 2, 'DrawerView.kt 两个会话点击路径都应走 closeDrawerIfConfigured');
  includesAll(NATIVE_STORE_KT, ['ChromeConfig', 'initialOpen'], 'NativeStateStore.kt 配置消费');
  assert.ok(!NATIVE_STORE_KT.includes('drawerOpen: Boolean = false'), 'NativeStateStore.kt 仍硬编码 drawerOpen=false');
});

test('Rust dispatch 具备 capability 校验函数', () => {
  includesAll(SHELL_API_RS, ['method_allowed', 'capability::for_profile'], 'shell_api.rs capability 校验');
});

test('每 profile 具备 resolver 与 transition，信号优先级/组合器/fallback/迟滞齐全', () => {
  for (const profile of PROFILES) {
    const p = config.profiles[profile];
    hasKeys(p.resolver, RESOLVER_KEYS, profile + '.resolver');
    assert.ok(Array.isArray(p.resolver.signalPriority) && p.resolver.signalPriority.length > 0, profile + ' resolver 缺信号优先级');
    assert.ok(['AND', 'OR'].includes(p.resolver.combinator), profile + ' resolver combinator 非法');
    assert.ok(p.resolver.fallback === null || PROFILES.includes(p.resolver.fallback), profile + ' resolver fallback 非法');
    assert.ok(p.resolver.hysteresisMs >= 0, profile + ' resolver 迟滞不能为负');
    hasKeys(p.transition, TRANSITION_PHASES, profile + '.transition');
    for (const phase of TRANSITION_PHASES) {
      hasKeys(p.transition[phase], ['owner', 'action'], profile + '.transition.' + phase);
      assert.ok(['shell', 'rust'].includes(p.transition[phase].owner), profile + ' ' + phase + ' 责任端非法');
    }
  }
  assert.equal(config.profiles.phone.resolver.fallback, null, 'phone 是兜底 profile，不能再指回自己');
  assert.equal(config.profiles.desktop.resolver.fallback, 'phone', 'desktop 兜底回 phone');
  includesAll(kt, ['resolveProfile', 'RESOLVERS', 'TRANSITIONS', 'data class Resolver', 'data class Transition'], 'ChromeConfig.kt resolver/transition');
  includesAll(rs, ['pub mod resolver', 'pub mod transition', 'for_profile', 'hysteresis_ms'], 'shell_config.rs resolver/transition');
});

test('运行时组件全部入表，每项有每 profile 存在性与三字段 data 引用', () => {
  for (const name of RUNTIME_COMPONENTS) {
    const comp = config.components[name];
    assert.ok(comp, '组件注册表缺运行时组件 ' + name);
    assert.deepEqual(Object.keys(comp.profiles).sort(), [...PROFILES].sort(), name + ' 的 profile 覆盖');
    for (const profile of PROFILES) {
      hasKeys(comp.profiles[profile], BEHAVIOR_KEYS, name + '.' + profile);
    }
    hasKeys(comp.data, DATA_KEYS, name + '.data');
    assert.deepEqual(Object.keys(comp.data).sort(), [...DATA_KEYS].sort(), name + '.data 只允许三字段');
    for (const domain of comp.data.dependsOn) {
      assert.ok(config.dataDomains[domain], name + ' 依赖未知数据域 ' + domain);
    }
  }
  includesAll(rs, RUNTIME_COMPONENTS.map(n => 'COMPONENT_' + upper(n)), 'shell_config.rs 运行时组件常量');
  includesAll(kt, RUNTIME_COMPONENTS.map(n => 'BEHAVIOR_PHONE_' + upper(n)), 'ChromeConfig.kt 运行时组件行为');
});

test('序号语义消费端：同一 view_gen 的连续两帧不被当作重复帧丢掉', () => {
  includesAll(SHELL_API_RS, [
    'eventSeq',
    'next_event_seq',
    'fetch_add',
    'obj.insert("eventSeq"',
  ], 'shell_api.rs 事件帧序');
  includesAll(MAIN_JS, [
    'eventSeqByKind',
    'nextSeenEventSeq',
    'e.payload?.eventSeq',
    'resolveProfile',
    '.resolver',
  ], 'main.js 帧序与 resolver 消费');
  const bridge = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeShellBridge.kt'), 'utf8');
  const viewState = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/ViewState.kt'), 'utf8');
  const store = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/NativeStateStore.kt'), 'utf8');
  includesAll(bridge, ['eventSeq', 'optLong("eventSeq"'], 'BridgeReply 帧序解析');
  includesAll(viewState, ['eventSeq', 'Json.long(o, "eventSeq")'], 'ViewState 帧序投影');
  includesAll(store, ['appliedSeq', 'eventSeq', 'appliedGen'], 'NativeStateStore 双维门控');
  const resolver = readFileSync(resolve(ROOT, 'app/src-tauri/android/native/ProfileResolver.kt'), 'utf8');
  includesAll(resolver, ['ChromeConfig.resolveProfile', 'hysteresisMs', 'Signals'], 'ProfileResolver 读配置');
});


const INTERACTIONS_KEYS = ['edgeTrigger', 'platformHooks', 'animation', 'conflicts', 'pitfallRef'];
const EDGE_KEYS = ['component', 'side', 'edgePx', 'lockAxis', 'passive', 'capture', 'preventDefaultOnlyAfterAxisLock', 'verticalScrollPassThrough', 'fallbackEntryPoint'];
const HOOK_IDS = ['systemGestureExclusion', 'backPressed', 'nativeDrag', 'facadeTouch', 'gestureState'];
const ANIMATION_KEYS = ['drawerSettleMs', 'drawerDismissMs', 'capsuleToggleMs', 'panelFadeMs'];

test('interactions 段结构齐全：手势触发区 / 平台 hook / 动画 / 冲突策略', () => {
  hasKeys(config, ['interactions'], '顶层');
  const ia = config.interactions;
  hasKeys(ia, INTERACTIONS_KEYS, 'interactions');
  const e = ia.edgeTrigger;
  hasKeys(e, EDGE_KEYS, 'interactions.edgeTrigger');
  assert.equal(e.component, 'leftDrawer');
  assert.equal(e.side, 'left');
  assert.equal(e.edgePx, 32, '左缘触发区必须与 Android 系统手势豁免区同为 32');
  assert.equal(e.lockAxis, 'horizontal');
  assert.equal(e.passive, false);
  assert.equal(e.capture, true);
  assert.equal(e.preventDefaultOnlyAfterAxisLock, true);
  assert.equal(e.verticalScrollPassThrough, true);
  assert.equal(e.fallbackEntryPoint, 'footBar');
  assert.ok(Array.isArray(ia.platformHooks) && ia.platformHooks.length >= 5);
  for (const key of ANIMATION_KEYS) {
    assert.ok(Number.isInteger(ia.animation[key]) && ia.animation[key] > 0, '动画时长 ' + key + ' 非法');
  }
  assert.equal(ia.animation.hysteresisMsFromProfile, true);
  assert.ok(ia.conflicts.systemBackVsDrawer.includes('systemGestureExclusionRects'));
  assert.ok(ia.conflicts.horizontalVsVertical.includes('preventDefault'));
  assert.ok(ia.conflicts.drawerVsRightDrawer.includes('mutuallyExclusiveWith'));
  assert.ok(ia.conflicts.drawerVsFixedBars.includes('#__pocket_bar'));
  assert.ok(ia.conflicts.embeddedMode.includes('single injected facade'));
  assert.ok(ia.pitfallRef.includes('§3.4'));
});

test('平台 hook 存在性：配置声明的 hook 符号在对应源码中真实存在', () => {
  const MAIN_ACTIVITY = resolve(ROOT, 'app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt');
  const LIB_RS = resolve(ROOT, 'app/src-tauri/src/lib.rs');
  const MAIN_JS = resolve(ROOT, 'app/src/main.js');
  const sources = {
    'app/src-tauri/gen/android/app/src/main/java/com/yekz/dshpocket/MainActivity.kt': readFileSync(MAIN_ACTIVITY, 'utf8'),
    'app/src-tauri/src/lib.rs': readFileSync(LIB_RS, 'utf8'),
    'app/src/main.js': readFileSync(MAIN_JS, 'utf8')
  };
  for (const hook of config.interactions.platformHooks) {
    const body = sources[hook.source];
    assert.ok(body, 'hook ' + hook.id + ' 的源码路径不存在：' + hook.source);
    for (const symbol of hook.symbols) {
      assert.ok(body.includes(symbol), 'hook ' + hook.id + ' 缺符号 ' + symbol + '（' + hook.source + '）');
    }
  }
  for (const id of HOOK_IDS) {
    const hook = config.interactions.platformHooks.find(h => h.id === id);
    assert.ok(hook && hook.required === true, '必需 hook 未声明：' + id);
  }
});

test('interactions 生成物一致：Kotlin 与 Rust 都暴露手势/hook/动画常量', () => {
  const e = config.interactions.edgeTrigger;
  const ktEdge = ktDecl('EDGE_TRIGGER');
  // ktDecl 匹配 ' EDGE_TRIGGER:'，返回整条初始化语句；再从全文中取初始化体。
  const ktEdgeBody = kt.slice(kt.indexOf('val EDGE_TRIGGER: EdgeTrigger = EdgeTrigger('), kt.indexOf('fallbackEntryPoint', kt.indexOf('val EDGE_TRIGGER')) + 80);
  includesAll(ktEdgeBody, [
    'component = ' + ktString(e.component),
    'edgePx = ' + e.edgePx,
    'lockAxis = ' + ktString(e.lockAxis),
    'passive = false',
    'capture = true',
    'fallbackEntryPoint = ' + ktString(e.fallbackEntryPoint)
  ], 'ChromeConfig.kt EDGE_TRIGGER');
  includesAll(kt, [
    'data class PlatformHook',
    'PLATFORM_HOOKS',
    'hookPresent',
    'animationMs',
    'ANIMATION',
    'CONFLICTS',
    'PITFALL_REF'
  ], 'ChromeConfig.kt interactions');
  for (const id of HOOK_IDS) {
    assert.ok(kt.includes('id = ' + ktString(id)), 'ChromeConfig.kt 缺 hook ' + id);
  }
  const rsEdge = [
    'EDGE_COMPONENT: &str = ' + rsString(e.component),
    'EDGE_PX: u32 = ' + e.edgePx,
    'LOCK_AXIS: &str = ' + rsString(e.lockAxis),
    'EDGE_PASSIVE: bool = false',
    'EDGE_CAPTURE: bool = true',
    'PREVENT_DEFAULT_AFTER_AXIS_LOCK: bool = true',
    'FALLBACK_ENTRY_POINT: &str = ' + rsString(e.fallbackEntryPoint)
  ];
  includesAll(rs, rsEdge, 'shell_config.rs interactions.edge');
  includesAll(rs, ['pub mod interactions', 'pub struct Hook', 'PLATFORM_HOOKS', 'hook_present', 'PITFALL_REF'], 'shell_config.rs interactions');
  for (const id of HOOK_IDS) {
    assert.ok(rs.includes('id: ' + rsString(id)), 'shell_config.rs 缺 hook ' + id);
  }
  for (const key of ANIMATION_KEYS) {
    const constName = 'ANIM_' + upper(key);
    assert.ok(rs.includes(constName + ': u64 = ' + config.interactions.animation[key]), 'shell_config.rs 缺动画常量 ' + constName);
  }
});

