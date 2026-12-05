// 生成物，禁手改。事实源：app/shell/chrome-config.json
// 生成命令：node tools/generate-chrome-config.mjs；新鲜度守卫：test/guards/chrome-config.test.js
// 同 GeneratedContracts.kt 纪律：只改 JSON 再重新生成，不手改生成物。

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = resolve(ROOT, 'app/shell/chrome-config.json');
const KT_PATH = resolve(ROOT, 'app/src-tauri/android/native/ChromeConfig.kt');
const RS_PATH = resolve(ROOT, 'app/src-tauri/src/shell_config.rs');

const HEADER = [
  '生成物，禁手改。事实源：app/shell/chrome-config.json',
  '生成命令：node tools/generate-chrome-config.mjs',
  '新鲜度守卫：test/guards/chrome-config.test.js',
  '同 GeneratedContracts.kt 纪律：只改 JSON 再重新生成，不手改生成物。'
];

export function generate(config) {
  return {
    kt: generateKotlin(config),
    rs: generateRust(config)
  };
}

function kotlinString(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function constName(...parts) {
  return parts.join('_').toUpperCase().replace(/[^A-Z0-9_]/g, '_');
}

function kotlinList(items) {
  if (items.length === 0) return 'emptyList<String>()';
  return 'listOf(' + items.map(kotlinString).join(', ') + ')';
}

function kotlinBool(value) {
  return value ? 'true' : 'false';
}

function kotlinMap(pairs, indent = '    ') {
  if (pairs.length === 0) return 'emptyMap<String, String>()';
  const lines = pairs.map(([k, v]) => indent + '    ' + kotlinString(k) + ' to ' + v);
  return 'mapOf(\n' + lines.join(',\n') + '\n' + indent + ')';
}

// 调用方已经生成好「key to value」整行时直接拼装，避免把字符串当 [k,v] 解构。
function kotlinMapFromLines(lines, indent = '    ') {
  if (lines.length === 0) return 'emptyMap<String, String>()';
  return 'mapOf(\n' + lines.map(line => indent + '    ' + line).join(',\n') + '\n' + indent + ')';
}

function generateKotlin(config) {
  const out = [];
  for (const line of HEADER) out.push('// ' + line);
  out.push('');
  out.push('object ChromeConfig {');
  out.push('  const val SCHEMA_VERSION: Int = ' + config.schemaVersion);

  const profiles = Object.keys(config.profiles);
  const components = Object.keys(config.components);
  const settingsItems = Object.keys(config.settingsItems);

  out.push('');
  out.push('  val PROFILES = ' + kotlinList(profiles));
  out.push('  val COMPONENTS = ' + kotlinList(components));
  out.push('  val SETTINGS_ITEMS = ' + kotlinList(settingsItems));

  out.push('');
  out.push('  // 每组件每 profile 的八项行为，逐条生成，便于逐字段比对。');
  for (const component of components) {
    for (const profile of profiles) {
      const b = config.components[component].profiles[profile];
      const prefix = constName('BEHAVIOR', profile, component);
      out.push('  const val ' + prefix + '_PRESENT: Boolean = ' + kotlinBool(b.present));
      out.push('  const val ' + prefix + '_INITIAL_OPEN: Boolean = ' + kotlinBool(b.initialOpen));
      out.push('  const val ' + prefix + '_CLOSE_ON_SESSION_PICK: Boolean = ' + kotlinBool(b.closeOnSessionPick));
      out.push('  val ' + prefix + '_LAYOUT: String? = ' + (b.layout === null ? 'null' : kotlinString(b.layout)));
      out.push('  const val ' + prefix + '_ENTRY_POINT: String = ' + kotlinString(b.entryPoint));
      out.push('  val ' + prefix + '_VISIBLE_WHEN: String? = ' + (b.visibleWhen === null ? 'null' : kotlinString(JSON.stringify(b.visibleWhen))));
      out.push('  val ' + prefix + '_WIDTH: String = ' + kotlinString(JSON.stringify(b.width)));
      out.push('  val ' + prefix + '_MUTUALLY_EXCLUSIVE_WITH = ' + kotlinList(b.mutuallyExclusiveWith));
    }
  }

  out.push('');
  out.push('  // 组件数据声明：投影索引，只记组件读什么、从哪来。');
  for (const component of components) {
    const d = config.components[component].data;
    const prefix = constName('DATA', component);
    out.push('  val ' + prefix + '_DEPENDS_ON = ' + kotlinList(d.dependsOn));
    out.push('  val ' + prefix + '_FIELDS = ' + kotlinList(d.fields));
    out.push('  val ' + prefix + '_SOURCE: String = ' + kotlinString(JSON.stringify(d.source)));
  }

  out.push('');
  out.push('  // 设置项声明。');
  for (const item of settingsItems) {
    const s = config.settingsItems[item];
    const prefix = constName('SETTING', item);
    out.push('  const val ' + prefix + '_CLASS: String = ' + kotlinString(s.class));
    out.push('  const val ' + prefix + '_CAPABILITY: String = ' + kotlinString(s.requiredCapability));
    out.push('  const val ' + prefix + '_PERMISSION_POLICY: String = ' + kotlinString(s.permissionPolicy));
    out.push('  const val ' + prefix + '_DATA_DOMAIN: String = ' + kotlinString(s.dataDomain));
    for (const profile of profiles) {
      const perm = s.runtimePermission[profile];
      out.push('  val ' + prefix + '_' + constName('PERMISSION', profile) + ' = ' + (perm === null ? 'emptyList<String>()' : kotlinList(perm)));
      out.push('  val ' + prefix + '_' + constName('ENTRYPOINT', profile) + ': String? = ' + (s.uiEntrypoint[profile] === null ? 'null' : kotlinString(s.uiEntrypoint[profile])));
      out.push('  const val ' + prefix + '_' + constName('PRESENT', profile) + ': Boolean = ' + kotlinBool(s.present[profile]));
    }
  }

  out.push('');
  out.push('  private fun behaviorKey(profile: String, component: String): String = profile + "." + component');
  out.push('');
  out.push('  private val BEHAVIORS: Map<String, Behavior> = mapOf(');
  const behaviorPairs = [];
  for (const profile of profiles) {
    for (const component of components) {
      const b = config.components[component].profiles[profile];
      behaviorPairs.push(
        '    ' + kotlinString(profile + '.' + component) + ' to Behavior(' +
        'present = ' + kotlinBool(b.present) + ', ' +
        'initialOpen = ' + kotlinBool(b.initialOpen) + ', ' +
        'closeOnSessionPick = ' + kotlinBool(b.closeOnSessionPick) + ', ' +
        'layout = ' + (b.layout === null ? 'null' : kotlinString(b.layout)) + ', ' +
        'entryPoint = ' + kotlinString(b.entryPoint) + ', ' +
        'width = ' + kotlinString(JSON.stringify(b.width)) + ', ' +
        'visibleWhen = ' + (b.visibleWhen === null ? 'null' : kotlinString(JSON.stringify(b.visibleWhen))) + ', ' +
        'mutuallyExclusiveWith = ' + kotlinList(b.mutuallyExclusiveWith) + ')'
      );
    }
  }
  out.push(behaviorPairs.join(',\n'));
  out.push('  )');
  out.push('');
  out.push('  data class Behavior(');
  out.push('    val present: Boolean,');
  out.push('    val initialOpen: Boolean,');
  out.push('    val closeOnSessionPick: Boolean,');
  out.push('    val layout: String?,');
  out.push('    val entryPoint: String,');
  out.push('    val width: String,');
  out.push('    val visibleWhen: String?,');
  out.push('    val mutuallyExclusiveWith: List<String>');
  out.push('  )');
  out.push('');
  out.push('  @JvmStatic fun behavior(profile: String, component: String): Behavior? = BEHAVIORS[behaviorKey(profile, component)]');
  out.push('  @JvmStatic fun present(profile: String, component: String): Boolean = behavior(profile, component)?.present ?: false');
  out.push('  @JvmStatic fun initialOpen(profile: String, component: String): Boolean = behavior(profile, component)?.initialOpen ?: false');
  out.push('  @JvmStatic fun closeOnSessionPick(profile: String, component: String): Boolean = behavior(profile, component)?.closeOnSessionPick ?: false');
  out.push('  @JvmStatic fun layout(profile: String, component: String): String? = behavior(profile, component)?.layout');
  out.push('  @JvmStatic fun entryPoint(profile: String, component: String): String? = behavior(profile, component)?.entryPoint');
  out.push('  @JvmStatic fun width(profile: String, component: String): String? = behavior(profile, component)?.width');
  out.push('  @JvmStatic fun visibleWhen(profile: String, component: String): String? = behavior(profile, component)?.visibleWhen');
  out.push('  @JvmStatic fun mutuallyExclusiveWith(profile: String, component: String): List<String> = behavior(profile, component)?.mutuallyExclusiveWith ?: emptyList()');
  out.push('');
  out.push('  data class ComponentData(');
  out.push('    val dependsOn: List<String>,');
  out.push('    val fields: List<String>,');
  out.push('    val source: String,');
  out.push('  )');
  out.push('');
  out.push('  private val COMPONENT_DATA: Map<String, ComponentData> = mapOf(');
  const dataPairs = components.map(component => {
    const d = config.components[component].data;
    return '    ' + kotlinString(component) + ' to ComponentData(' +
      'dependsOn = ' + kotlinList(d.dependsOn) + ', ' +
      'fields = ' + kotlinList(d.fields) + ', ' +
      'source = ' + kotlinString(JSON.stringify(d.source)) + ')';
   });
  out.push(dataPairs.join(',\n'));
  out.push('  )');
  out.push('');
  out.push('  @JvmStatic fun data(component: String): ComponentData? = COMPONENT_DATA[component]');

  out.push('');
  out.push('  data class SettingItem(');
  out.push('    val id: String,');
  out.push('    val classification: String,');
  out.push('    val requiredCapability: String,');
  out.push('    val runtimePermission: Map<String, List<String>>,');
  out.push('    val permissionPolicy: String,');
  out.push('    val dataDomain: String,');
  out.push('    val uiEntrypoint: Map<String, String?>,');
  out.push('    val present: Map<String, Boolean>');
  out.push('  )');
  out.push('');
  out.push('  private val SETTING_ITEMS_MAP: Map<String, SettingItem> = mapOf(');
  const settingPairs = settingsItems.map(item => {
    const s = config.settingsItems[item];
    const perms = profiles.map(p => kotlinString(p) + ' to ' + (s.runtimePermission[p] === null ? 'emptyList<String>()' : kotlinList(s.runtimePermission[p])));
    const entries = profiles.map(p => kotlinString(p) + ' to ' + (s.uiEntrypoint[p] === null ? 'null' : kotlinString(s.uiEntrypoint[p])));
    const presents = profiles.map(p => kotlinString(p) + ' to ' + kotlinBool(s.present[p]));
    return '    ' + kotlinString(item) + ' to SettingItem(' +
      'id = ' + kotlinString(item) + ', ' +
      'classification = ' + kotlinString(s.class) + ', ' +
      'requiredCapability = ' + kotlinString(s.requiredCapability) + ', ' +
      'runtimePermission = ' + kotlinMapFromLines(perms, '      ') + ', ' +
      'permissionPolicy = ' + kotlinString(s.permissionPolicy) + ', ' +
      'dataDomain = ' + kotlinString(s.dataDomain) + ', ' +
      'uiEntrypoint = ' + kotlinMapFromLines(entries, '      ') + ', ' +
      'present = ' + kotlinMapFromLines(presents, '      ') + ')';
  });
  out.push(settingPairs.join(',\n'));
  out.push('  )');
  out.push('');
  out.push('  @JvmStatic fun settingsItem(id: String): SettingItem? = SETTING_ITEMS_MAP[id]');
  out.push('  @JvmStatic fun settingsItemPresent(id: String, profile: String): Boolean = SETTING_ITEMS_MAP[id]?.present?.get(profile) ?: false');
  out.push('  @JvmStatic fun runtimePermission(id: String, profile: String): List<String> = SETTING_ITEMS_MAP[id]?.runtimePermission?.get(profile) ?: emptyList()');
  out.push('  @JvmStatic fun capability(id: String): String? = SETTING_ITEMS_MAP[id]?.requiredCapability');
  out.push('  @JvmStatic fun dataDomain(id: String): String? = SETTING_ITEMS_MAP[id]?.dataDomain');

  // capabilities：每 profile 允许的方法白名单；dispatch 只认这里登记的方法。
  const capProfiles = Object.keys(config.capabilities);
  out.push('');
  out.push('  val CAPABILITY_PROFILES = ' + kotlinList(capProfiles));
  for (const profile of capProfiles) {
    out.push('  val ' + constName('CAPABILITIES', profile) + ' = ' + kotlinList(config.capabilities[profile]));
  }
  out.push('  private val CAPABILITIES: Map<String, List<String>> = mapOf(');
  out.push(capProfiles.map(p => '    ' + kotlinString(p) + ' to ' + constName('CAPABILITIES', p)).join(',\n'));
  out.push('  )');
  out.push('  @JvmStatic fun allows(profile: String, method: String): Boolean = CAPABILITIES[profile]?.contains(method) ?: false');

  // profile resolver：按配置的信号优先级与组合器判定身份，fallback 兜底。
  out.push('');
  out.push('  data class Resolver(');
  out.push('    val signalPriority: List<String>,');
  out.push('    val combinator: String,');
  out.push('    val fallback: String?,');
  out.push('    val hysteresisMs: Long');
  out.push('  )');
  out.push('');
  out.push('  private val RESOLVERS: Map<String, Resolver> = mapOf(');
  const resolverPairs = Object.entries(config.profiles).map(([name, p]) => {
    const r = p.resolver;
    return '    ' + kotlinString(name) + ' to Resolver(' +
      'signalPriority = ' + kotlinList(r.signalPriority) + ', ' +
      'combinator = ' + kotlinString(r.combinator) + ', ' +
      'fallback = ' + (r.fallback === null ? 'null' : kotlinString(r.fallback)) + ', ' +
      'hysteresisMs = ' + r.hysteresisMs + 'L)';
  });
  out.push(resolverPairs.join(',\n'));
  out.push('  )');
  out.push('  @JvmStatic fun resolver(profile: String): Resolver? = RESOLVERS[profile]');
  out.push('  @JvmStatic fun signalPriority(profile: String): List<String> = RESOLVERS[profile]?.signalPriority ?: emptyList()');
  out.push('  @JvmStatic fun combinator(profile: String): String? = RESOLVERS[profile]?.combinator');
  out.push('  @JvmStatic fun fallback(profile: String): String? = RESOLVERS[profile]?.fallback');
  out.push('  @JvmStatic fun hysteresisMs(profile: String): Long = RESOLVERS[profile]?.hysteresisMs ?: 0L');
  out.push('  @JvmStatic fun resolveProfile(signals: Map<String, Boolean>, platform: String): String {');
  out.push('    for (profile in PROFILES) {');
  out.push('      val r = RESOLVERS[profile] ?: continue');
  out.push('      val matched = r.signalPriority.map { signals[it] ?: false }');
  out.push('      val ok = if (r.combinator == "OR") matched.any { it } else matched.all { it }');
  out.push('      if (ok) return profile');
  out.push('    }');
  out.push('    return RESOLVERS[platform]?.fallback ?: "phone"');
  out.push('  }');

  // profile transition：keep/close/reset 的责任端。
  out.push('');
  out.push('  data class Transition(val owner: String, val action: String)');
  out.push('  data class Transitions(val keep: Transition, val close: Transition, val reset: Transition)');
  out.push('  private val TRANSITIONS: Map<String, Transitions> = mapOf(');
  const transitionPairs = Object.entries(config.profiles).map(([name, p]) => {
    const t = p.transition;
    const tr = phase => 'Transition(owner = ' + kotlinString(t[phase].owner) + ', action = ' + kotlinString(t[phase].action) + ')';
    return '    ' + kotlinString(name) + ' to Transitions(keep = ' + tr('keep') + ', close = ' + tr('close') + ', reset = ' + tr('reset') + ')';
  });
  out.push(transitionPairs.join(',\n'));
  out.push('  )');
  out.push('  @JvmStatic fun transition(profile: String, phase: String): Transition? = when (phase) {');
  out.push('    "keep" -> TRANSITIONS[profile]?.keep');
  out.push('    "close" -> TRANSITIONS[profile]?.close');
  out.push('    "reset" -> TRANSITIONS[profile]?.reset');
  out.push('    else -> null');
  out.push('  }');

  // 交互配置：手势触发区、平台 hook、动画时长、冲突策略。
  const ia = config.interactions;
  out.push('');
  out.push('  data class EdgeTrigger(');
  out.push('    val component: String,');
  out.push('    val side: String,');
  out.push('    val edgePx: Int,');
  out.push('    val lockAxis: String,');
  out.push('    val passive: Boolean,');
  out.push('    val capture: Boolean,');
  out.push('    val preventDefaultOnlyAfterAxisLock: Boolean,');
  out.push('    val verticalScrollPassThrough: Boolean,');
  out.push('    val fallbackEntryPoint: String');
  out.push('  )');
  out.push('  val EDGE_TRIGGER: EdgeTrigger = EdgeTrigger(');
  out.push('    component = ' + kotlinString(ia.edgeTrigger.component) + ',');
  out.push('    side = ' + kotlinString(ia.edgeTrigger.side) + ',');
  out.push('    edgePx = ' + ia.edgeTrigger.edgePx + ',');
  out.push('    lockAxis = ' + kotlinString(ia.edgeTrigger.lockAxis) + ',');
  out.push('    passive = ' + kotlinBool(ia.edgeTrigger.passive) + ',');
  out.push('    capture = ' + kotlinBool(ia.edgeTrigger.capture) + ',');
  out.push('    preventDefaultOnlyAfterAxisLock = ' + kotlinBool(ia.edgeTrigger.preventDefaultOnlyAfterAxisLock) + ',');
  out.push('    verticalScrollPassThrough = ' + kotlinBool(ia.edgeTrigger.verticalScrollPassThrough) + ',');
  out.push('    fallbackEntryPoint = ' + kotlinString(ia.edgeTrigger.fallbackEntryPoint));
  out.push('  )');
  out.push('');
  out.push('  data class PlatformHook(');
  out.push('    val id: String,');
  out.push('    val platform: String,');
  out.push('    val source: String,');
  out.push('    val symbols: List<String>,');
  out.push('    val required: Boolean');
  out.push('  )');
  out.push('  val PLATFORM_HOOKS: List<PlatformHook> = listOf(');
  out.push(ia.platformHooks.map(h => '    PlatformHook(id = ' + kotlinString(h.id) + ', platform = ' + kotlinString(h.platform) + ', source = ' + kotlinString(h.source) + ', symbols = ' + kotlinList(h.symbols) + ', required = ' + kotlinBool(h.required) + ')').join(',\n'));
  out.push('  )');
  out.push('  @JvmStatic fun platformHooks(platform: String): List<PlatformHook> = PLATFORM_HOOKS.filter { it.platform == platform || it.platform == "any" }');
  out.push('  @JvmStatic fun hookPresent(platform: String, id: String): Boolean = platformHooks(platform).any { it.id == id }');
  out.push('');
  out.push('  val ANIMATION: String = ' + kotlinString(JSON.stringify(ia.animation)));
  out.push('  val CONFLICTS: String = ' + kotlinString(JSON.stringify(ia.conflicts)));
  out.push('  val PITFALL_REF: String = ' + kotlinString(ia.pitfallRef));
  out.push('  @JvmStatic fun animationMs(key: String): Long {');
  out.push('    return when (key) {');
  for (const [key, value] of Object.entries(ia.animation)) {
    if (typeof value === 'number') out.push('      ' + kotlinString(key) + ' -> ' + value + 'L');
  }
  out.push('      else -> 0L');
  out.push('    }');
  out.push('  }');

  out.push('}');
  out.push('');
  return out.join('\n');
}

function rustString(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function generateRust(config) {
  const out = [];
  for (const line of HEADER) out.push('// ' + line);
  out.push('');
  out.push('// 事件名 / 命令名 / 数据域名常量。Rust 业务代码不写这些字符串字面量。');
  out.push('');

  const eventNames = new Set();
  const commandNames = new Set();
  for (const component of Object.values(config.components)) {
    const source = component.data.source;
    for (const name of source.names || []) {
      if (source.type === 'command') commandNames.add(name);
      else eventNames.add(name);
    }
    for (const name of source.events || []) eventNames.add(name);
    for (const name of source.commands || []) commandNames.add(name);
  }
  for (const domain of Object.values(config.dataDomains)) {
    for (const name of domain.source.events || []) eventNames.add(name);
    for (const name of domain.source.commands || []) commandNames.add(name);
  }

  out.push('pub mod event {');
  for (const name of [...eventNames].sort()) {
    out.push('  pub const ' + constName('KIND', name) + ': &str = ' + rustString(name) + ';');
  }
  out.push('}');
  out.push('');
  out.push('pub mod command {');
  for (const name of [...commandNames].sort()) {
    out.push('  pub const ' + constName('METHOD', name) + ': &str = ' + rustString(name) + ';');
  }
  out.push('}');
  out.push('');
  out.push('pub mod domain {');
  for (const domain of Object.keys(config.dataDomains).sort()) {
    out.push('  pub const ' + constName('DOMAIN', domain) + ': &str = ' + rustString(domain) + ';');
  }
  out.push('}');
  out.push('');
  out.push('pub mod profile {');
  for (const profile of Object.keys(config.profiles).sort()) {
    out.push('  pub const ' + constName('PROFILE', profile) + ': &str = ' + rustString(profile) + ';');
  }
  out.push('}');
  out.push('');
  out.push('pub mod component {');
  for (const component of Object.keys(config.components).sort()) {
    out.push('  pub const ' + constName('COMPONENT', component) + ': &str = ' + rustString(component) + ';');
  }
  out.push('}');
  out.push('');
  out.push('pub mod setting {');
  for (const item of Object.keys(config.settingsItems).sort()) {
    out.push('  pub const ' + constName('ITEM', item) + ': &str = ' + rustString(item) + ';');
  }
  out.push('}');
  out.push('');
  out.push('pub mod capability {');
  for (const profile of Object.keys(config.capabilities).sort()) {
    const arr = config.capabilities[profile];
    out.push('  pub static ' + constName('PROFILE', profile) + ': &[&str] = &[');
    out.push('    ' + arr.map(rustString).join(', ') + ',');
    out.push('  ];');
  }
  out.push('');
  out.push("  pub fn for_profile(profile: &str) -> &'static [&'static str] {");
  out.push('    match profile {');
  for (const profile of Object.keys(config.capabilities).sort()) {
    out.push('      ' + rustString(profile) + ' => ' + constName('PROFILE', profile) + ',');
  }
  out.push('      _ => &[],');
  out.push('    }');
  out.push('  }');
  out.push('}');
  out.push('');
  out.push('pub mod resolver {');
  out.push('  pub struct ProfileResolver {');
  out.push("    pub signal_priority: &'static [&'static str],");
  out.push("    pub combinator: &'static str,");
  out.push("    pub fallback: Option<&'static str>,");
  out.push('    pub hysteresis_ms: u64,');
  out.push('  }');
  out.push('');
  for (const [name, p] of Object.entries(config.profiles)) {
    const r = p.resolver;
    out.push('  pub static ' + constName('RESOLVER', name) + ': ProfileResolver = ProfileResolver {');
    out.push('    signal_priority: &[' + r.signalPriority.map(rustString).join(', ') + '],');
    out.push('    combinator: ' + rustString(r.combinator) + ',');
    out.push('    fallback: ' + (r.fallback === null ? 'None' : 'Some(' + rustString(r.fallback) + ')') + ',');
    out.push('    hysteresis_ms: ' + r.hysteresisMs + ',');
    out.push('  };');
  }
  out.push("  pub fn for_profile(profile: &str) -> Option<&'static ProfileResolver> {");
  out.push('    match profile {');
  for (const profile of Object.keys(config.profiles).sort()) {
    out.push('      ' + rustString(profile) + ' => Some(&' + constName('RESOLVER', profile) + '),');
  }
  out.push('      _ => None,');
  out.push('    }');
  out.push('  }');
  out.push('}');
  out.push('');
  out.push('pub mod transition {');
  out.push('  pub struct Transition {');
  out.push("    pub owner: &'static str,");
  out.push("    pub action: &'static str,");
  out.push('  }');
  out.push('  pub struct Transitions {');
  out.push('    pub keep: Transition,');
  out.push('    pub close: Transition,');
  out.push('    pub reset: Transition,');
  out.push('  }');
  for (const [name, p] of Object.entries(config.profiles)) {
    const t = p.transition;
    const tr = phase => 'Transition { owner: ' + rustString(t[phase].owner) + ', action: ' + rustString(t[phase].action) + ' }';
    out.push('  pub static ' + constName('TRANSITION', name) + ': Transitions = Transitions {');
    out.push('    keep: ' + tr('keep') + ',');
    out.push('    close: ' + tr('close') + ',');
    out.push('    reset: ' + tr('reset') + ',');
    out.push('  };');
  }
  out.push("  pub fn for_profile(profile: &str) -> Option<&'static Transitions> {");
  out.push('    match profile {');
  for (const profile of Object.keys(config.profiles).sort()) {
    out.push('      ' + rustString(profile) + ' => Some(&' + constName('TRANSITION', profile) + '),');
  }
  out.push('      _ => None,');
  out.push('    }');
  out.push('  }');
  out.push('}');
  out.push('');

  // 交互配置：手势触发区、平台 hook、动画时长、冲突策略。
  const ia = config.interactions;
  out.push('pub mod interactions {');
  out.push('  pub const EDGE_COMPONENT: &str = ' + rustString(ia.edgeTrigger.component) + ';');
  out.push('  pub const EDGE_SIDE: &str = ' + rustString(ia.edgeTrigger.side) + ';');
  out.push('  pub const EDGE_PX: u32 = ' + ia.edgeTrigger.edgePx + ';');
  out.push('  pub const LOCK_AXIS: &str = ' + rustString(ia.edgeTrigger.lockAxis) + ';');
  out.push('  pub const EDGE_PASSIVE: bool = ' + (ia.edgeTrigger.passive ? 'true' : 'false') + ';');
  out.push('  pub const EDGE_CAPTURE: bool = ' + (ia.edgeTrigger.capture ? 'true' : 'false') + ';');
  out.push('  pub const PREVENT_DEFAULT_AFTER_AXIS_LOCK: bool = ' + (ia.edgeTrigger.preventDefaultOnlyAfterAxisLock ? 'true' : 'false') + ';');
  out.push('  pub const VERTICAL_SCROLL_PASS_THROUGH: bool = ' + (ia.edgeTrigger.verticalScrollPassThrough ? 'true' : 'false') + ';');
  out.push('  pub const FALLBACK_ENTRY_POINT: &str = ' + rustString(ia.edgeTrigger.fallbackEntryPoint) + ';');
  out.push('');
  out.push('  pub struct Hook {');
  out.push("    pub id: &'static str,");
  out.push("    pub platform: &'static str,");
  out.push("    pub source: &'static str,");
  out.push("    pub symbols: &'static [&'static str],");
  out.push('    pub required: bool,');
  out.push('  }');
  for (const h of ia.platformHooks) {
    out.push('  pub static HOOK_' + h.id.toUpperCase().replace(/[^A-Z0-9_]/g, '_') + ': Hook = Hook {');
    out.push('    id: ' + rustString(h.id) + ',');
    out.push('    platform: ' + rustString(h.platform) + ',');
    out.push('    source: ' + rustString(h.source) + ',');
    out.push('    symbols: &[' + h.symbols.map(rustString).join(', ') + '],');
    out.push('    required: ' + (h.required ? 'true' : 'false') + ',');
    out.push('  };');
  }
  out.push('  pub static PLATFORM_HOOKS: &[&Hook] = &[');
  for (const h of ia.platformHooks) out.push('    &HOOK_' + h.id.toUpperCase().replace(/[^A-Z0-9_]/g, '_') + ',');
  out.push('  ];');
  out.push('');
  out.push('  pub fn hook_present(platform: &str, id: &str) -> bool {');
  out.push('    PLATFORM_HOOKS.iter().any(|h| (h.platform == platform || h.platform == "any") && h.id == id)');
  out.push('  }');
  for (const [key, value] of Object.entries(ia.animation)) {
    if (typeof value === 'number') out.push('  pub const ANIM_' + key.toUpperCase().replace(/[^A-Z0-9_]/g, '_') + ': u64 = ' + value + ';');
  }
  out.push('  pub const PITFALL_REF: &str = ' + rustString(ia.pitfallRef) + ';');
  out.push('}');
  out.push('');

  return out.join('\n');
}

function main() {
  const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  const files = generate(config);
  writeFileSync(KT_PATH, files.kt, 'utf8');
  writeFileSync(RS_PATH, files.rs, 'utf8');
  process.stdout.write('generated ' + KT_PATH + '\n');
  process.stdout.write('generated ' + RS_PATH + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
