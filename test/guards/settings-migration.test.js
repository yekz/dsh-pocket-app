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

test('待办已登记 clipboard/dialog/fs 安全边界待验证项', () => {
  assert.ok(TODO.includes('clipboard.write / dialog / fs 安全边界待验证'), '待办缺安全审计待验证项');
  assert.ok(TODO.includes('路径白名单'), '待办缺路径白名单判据');
  assert.ok(TODO.includes('4 MB'), '待办缺大小上限判据');
});
