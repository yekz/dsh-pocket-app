import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 原生 Kotlin 源码的读取口径。
 *
 * 守卫分两类：行为断言只关心「这段逻辑在 native/ 里存在」，代码在哪个文件无所谓；
 * 边界断言只关心「这段逻辑已经从壳里搬走」，必须读具体文件。
 * nativeSource() 给前者用，readNative(name) 给后者用。
 */
const here = dirname(fileURLToPath(import.meta.url));
export const NATIVE_DIR = resolve(here, '../../app/src-tauri/android/native');

/** 枚举入库的原生 Kotlin 源。gen/ 是构建产物，不读。 */
export function nativeFiles() {
  return readdirSync(NATIVE_DIR).filter((name) => name.endsWith('.kt')).sort();
}

/** 读单个原生源文件。边界断言专用。 */
export function readNative(name) {
  // 本机工作树是 CRLF、git 索引是 LF。守卫按 LF 写正则，这里统一归一化。
  return readFileSync(resolve(NATIVE_DIR, name), 'utf8').replaceAll('\r\n', '\n');
}

/** 全量拼接。行为断言专用，代码在哪个文件都能找到。 */
export function nativeSource() {
  return nativeFiles().map((name) => readNative(name)).join('\n');
}
