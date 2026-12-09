// settings-migration 守卫：跨仓偏好迁移契约，文档与源码一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const PLAN = readFileSync(resolve(ROOT, 'docs/方案/2026-12-05-壳与Rust统一接口与壳UI配置化.md'), 'utf8');
const TODO = readFileSync(resolve(ROOT, 'docs/待办.md'), 'utf8');
const LIB = readFileSync(resolve(ROOT, 'app/src-tauri/src/lib.rs'), 'utf8');

test('方案文档含跨仓偏好迁移完整契约', () => {
  for (const needle of [
    '跨仓偏好迁移',
    '版本门控',
    '双读单写过渡',
    '旧值迁移',
    '回滚开关',
    '插件仓需同步测试的契约清单',
    'pocket.themeColor',
    'dsh_theme',
    'dsh_notify',
    'clipboard.write',
    '路径白名单',
  ]) assert.ok(PLAN.includes(needle), '方案文档缺契约 ' + needle);
});

test('Rust Settings 含 themeColor / notifyPrefs / schemaVersion 与原子写', () => {
  for (const needle of [
    'schema_version: u32',
    'theme_color: String',
    'notify_prefs: NotifyPrefs',
    'fn normalize_theme_color',
    'fn write_settings_at',
    'std::fs::rename',
    'set_permissions',
  ]) assert.ok(LIB.includes(needle), 'lib.rs 缺字段或原子写 ' + needle);
});

test('clipboard/dialog/fs 安全边界已落地（待办完成后改验实现）', () => {
  // 2026-12-09 已实施桌面适配层并从待办删除该条（铁律 5：做完即删）。
  // 守卫从「待办登记」演进为「实现存在」，避免已完成项因待办删除而永久红灯。
  const guard = readFileSync(resolve(ROOT, 'test/guards/desktop-media-adapter.test.js'), 'utf8');
  assert.ok(guard.includes('writeText'), '桌面剪贴板纯文本写入守卫必须存在');
  assert.ok(guard.includes('4 MB') || guard.includes('4 \\* 1024'), '文件大小上限守卫必须存在');
  assert.ok(guard.includes('tauri:dialog') || guard.includes('dialog:default'), 'dialog/fs 权限作用域守卫必须存在');
});
