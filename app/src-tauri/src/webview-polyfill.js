// 老 WebView 的 ECMAScript 补丁。
//
// 背景：MuMu 等模拟器、部分国产 ROM 内置的 Android System WebView 长期停在
// Chromium 110 左右，缺 Promise.withResolvers（Chromium 119 才有）等较新的内建。
// DSH 前端在「打开会话」的构造器里用了 Promise.withResolvers，
// 于是在这些设备上点会话只会抛 `Uncaught TypeError: Promise.withResolvers is not a function`，
// 现象就是「点了没反应、点不开」。
//
// 这里按「缺了才补」的方式补齐一批 ES2024 内建，保证新版前端在旧 WebView 上也能跑。
// 注入时机：页面加载后由 Rust 侧 eval（桌面端子 webview 另外在 document start 注入）。
// 全部实现都遵循规范语义，只覆盖浏览器缺的那几个，不覆盖已有的实现。
(function () {
  'use strict';

  // Promise.withResolvers（Chromium 119+）
  if (typeof Promise.withResolvers !== 'function') {
    Promise.withResolvers = function () {
      var resolve, reject;
      var promise = new Promise(function (res, rej) {
        resolve = res;
        reject = rej;
      });
      return { promise: promise, resolve: resolve, reject: reject };
    };
  }

  // Promise.try（Chromium 128+）
  if (typeof Promise.try !== 'function') {
    Promise.try = function (fn) {
      var args = Array.prototype.slice.call(arguments, 1);
      return new Promise(function (resolve) {
        resolve(fn.apply(undefined, args));
      });
    };
  }

  // Object.groupBy / Map.groupBy（Chromium 117+）
  function groupByImpl(items, callback, asMap) {
    var out = asMap ? new Map() : Object.create(null);
    var i = 0;
    for (var item of items) {
      var k = callback(item, i++);
      if (asMap) {
        var bucket = out.get(k);
        if (!bucket) {
          bucket = [];
          out.set(k, bucket);
        }
        bucket.push(item);
      } else {
        if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = [];
        out[k].push(item);
      }
    }
    return out;
  }
  if (typeof Object.groupBy !== 'function') {
    Object.groupBy = function (items, callback) {
      return groupByImpl(items, callback, false);
    };
  }
  if (typeof Map.groupBy !== 'function') {
    Map.groupBy = function (items, callback) {
      return groupByImpl(items, callback, true);
    };
  }

  // Set.prototype 的集合运算方法（Chromium 122+）
  if (typeof Set.prototype.union !== 'function') {
    Set.prototype.union = function (other) {
      var out = new Set(this);
      for (var v of other) out.add(v);
      return out;
    };
  }
  if (typeof Set.prototype.intersection !== 'function') {
    Set.prototype.intersection = function (other) {
      var out = new Set();
      var self = this;
      for (var v of other) if (self.has(v)) out.add(v);
      return out;
    };
  }
  if (typeof Set.prototype.difference !== 'function') {
    Set.prototype.difference = function (other) {
      var out = new Set();
      for (var v of this) if (!other.has(v)) out.add(v);
      return out;
    };
  }
  if (typeof Set.prototype.symmetricDifference !== 'function') {
    Set.prototype.symmetricDifference = function (other) {
      var out = new Set();
      var self = this;
      for (var v of this) if (!other.has(v)) out.add(v);
      for (var w of other) if (!self.has(w)) out.add(w);
      return out;
    };
  }
  if (typeof Set.prototype.isSubsetOf !== 'function') {
    Set.prototype.isSubsetOf = function (other) {
      for (var v of this) if (!other.has(v)) return false;
      return true;
    };
  }
  if (typeof Set.prototype.isSupersetOf !== 'function') {
    Set.prototype.isSupersetOf = function (other) {
      for (var v of other) if (!this.has(v)) return false;
      return true;
    };
  }
  if (typeof Set.prototype.isDisjointFrom !== 'function') {
    Set.prototype.isDisjointFrom = function (other) {
      for (var v of this) if (other.has(v)) return false;
      return true;
    };
  }

  // Array.fromAsync（Chromium 121+）
  if (typeof Array.fromAsync !== 'function') {
    Array.fromAsync = async function (items, mapFn, thisArg) {
      var out = [];
      var i = 0;
      for await (var v of items) {
        out.push(mapFn ? await mapFn.call(thisArg, v, i++) : v);
      }
      return out;
    };
  }

  // String.prototype.isWellFormed / toWellFormed（Chromium 111+）
  if (typeof String.prototype.isWellFormed !== 'function') {
    String.prototype.isWellFormed = function () {
      var s = String(this);
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          var n = s.charCodeAt(i + 1);
          if (!(n >= 0xdc00 && n <= 0xdfff)) return false;
          i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          return false;
        }
      }
      return true;
    };
  }
  if (typeof String.prototype.toWellFormed !== 'function') {
    String.prototype.toWellFormed = function () {
      var s = String(this);
      var out = '';
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          var n = s.charCodeAt(i + 1);
          if (n >= 0xdc00 && n <= 0xdfff) {
            out += s.charAt(i) + s.charAt(i + 1);
            i++;
          } else {
            out += '\uFFFD';
          }
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          out += '\uFFFD';
        } else {
          out += s.charAt(i);
        }
      }
      return out;
    };
  }

  // URL.canParse（Chromium 120+）
  if (typeof URL !== 'undefined' && typeof URL.canParse !== 'function') {
    URL.canParse = function (url, base) {
      try {
        // base 为 undefined 时按绝对地址解析
        return !!new URL(url, base);
      } catch (e) {
        return false;
      }
    };
  }

  // RegExp.escape（Chromium 136+）
  if (typeof RegExp.escape !== 'function') {
    RegExp.escape = function (str) {
      return String(str).replace(/[\\^$.*+?()[\]{}|\/-]/g, '\\$&');
    };
  }
})();
