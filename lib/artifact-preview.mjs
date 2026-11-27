// 产物预览页：把文件内容 + 三个开源渲染库打成一个自包含 HTML，交给 App 内 WebView 加载。
// 渲染库由 tools/build-artifact-preview.mjs 打成 lib/artifact-preview-vendor.js（离线可用）。
// 安全：所有 HTML 经 DOMPurify 净化；文件内容当纯文本用 JSON 转义嵌入，绝不拼进可执行脚本。

/** 可预览的扩展名：Markdown + 常见代码/配置文本。二进制/压缩包一律不预览。 */
const PREVIEW_EXT = new Set([
  'md', 'markdown', 'mdx',
  'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx',
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'ini', 'conf',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'swift',
  'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd',
  'html', 'htm', 'css', 'scss', 'less', 'sass', 'vue', 'svelte',
  'sql', 'graphql', 'proto', 'xml', 'svg', 'dockerfile', 'makefile',
  'txt', 'log', 'csv', 'env', 'properties', 'diff', 'patch', 'gitignore',
]);

/** 判扩展名是否可预览。无扩展名、二进制扩展名都返回 false。 */
export function isPreviewable(name) {
  if (typeof name !== 'string') return false;
  const base = name.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) {
    // Dockerfile / Makefile 这类没有点但语义是文本的，按大写文件名认。
    const upper = base.toUpperCase();
    return upper === 'DOCKERFILE' || upper === 'MAKEFILE' || upper === 'GITIGNORE';
  }
  return PREVIEW_EXT.has(base.slice(dot + 1).toLowerCase());
}

/** 是不是 Markdown 文件（决定用 markdown-it 还是代码高亮）。 */
export function isMarkdown(name) {
  if (typeof name !== 'string') return false;
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return ext === 'md' || ext === 'markdown' || ext === 'mdx';
}

/** 把任意文本安全嵌入 <script>：JSON 转义后，再把可闭合标签的字符转成 unicode 转义。 */
function scriptJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** HTML 文本转义（标题等用）。 */
function htmlText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 生成自包含预览 HTML。
 * @param {object} opts
 * @param {string} opts.vendorJs 渲染库 bundle 原文（markdown-it/highlight.js/DOMPurify）
 * @param {string} opts.name 文件名
 * @param {string} opts.content 文件文本
 * @param {string} [opts.diffUrl] diff 代理端点 URL；给了就在标题栏显示「预览 / diff」切换。
 * @returns {string} 完整 HTML 文档
 */
export function buildPreviewHtml({ vendorJs = '', name = '', content = '', diffUrl = '' } = {}) {
  const md = isMarkdown(name);
  const title = htmlText(name || '产物预览');
  const contentJson = scriptJson(content);
  const diffUrlJson = scriptJson(diffUrl || '');
  const hasDiff = typeof diffUrl === 'string' && diffUrl.length > 0;
  // 顶部避让由原生 WebView 的 topMargin 处理；CSS 不再重复计算，
  // 否则标题会被顶下一大截。顶栏用普通流布局，紧贴内容顶部。
  // 模式切换放标题栏右侧，不单独占一行；有 diff 时默认进 diff。id 保留 pv-mode，供既有守卫钉住。
  const modeTabs = hasDiff
    ? '<div class="pv-seg" id="pv-mode"><button id="pv-tab-file" class="pv-tab" type="button">预览</button><button id="pv-tab-diff" class="pv-tab on" type="button">diff</button></div>'
    : '';
  return '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
    + '<title>' + title + '</title>'
    + '<style>' + PREVIEW_CSS + '</style>'
    + '</head><body>'
    + '<header class="pv-bar"><div class="pv-heading"><span class="pv-title">' + title + '</span><span class="pv-sub" id="pv-sub"></span></div>' + modeTabs + '</header>'
    + '<main id="pv-body" class="pv-body"><div id="pv-out" class="pv-out"></div></main>'
    + '<script>' + vendorJs + '<\/script>'
    + '<script>' + renderScript({ md, name, contentJson, diffUrlJson, hasDiff }) + '<\/script>'
    + '</body></html>';
}

function renderScript({ md, name, contentJson, diffUrlJson, hasDiff }) {
  const lang = String(name).slice(String(name).lastIndexOf('.') + 1).toLowerCase();
  return [
    '(function(){',
    '  var L = window.__dshPreviewLibs || {};',
    '  var CONTENT = ' + contentJson + ';',
    '  var DIFF_URL = ' + diffUrlJson + ';',
    '  var HAS_DIFF = ' + (hasDiff ? 'true' : 'false') + ';',
    '  var MD = ' + (md ? 'true' : 'false') + ';',
    '  var LANG = ' + scriptJson(lang) + ';',
    '  var NAMES = {"js":"JavaScript","jsx":"JavaScript","mjs":"JavaScript","cjs":"JavaScript","ts":"TypeScript","tsx":"TypeScript","md":"Markdown","markdown":"Markdown","json":"JSON","py":"Python","go":"Go","rs":"Rust","java":"Java","kt":"Kotlin","css":"CSS","html":"HTML","sh":"Shell","sql":"SQL"};',
    '  var subEl = document.getElementById("pv-sub");',
    '  if (subEl) subEl.textContent = (NAMES[LANG] || (LANG ? LANG.toUpperCase() : "文本")) + " · " + String(CONTENT).split("\\n").length + " 行 · UTF-8";',
    '  function done(){ try{ window.DshPreview && window.DshPreview.ready && window.DshPreview.ready(); }catch(e){} }',
    '  function closeIt(){ try{ if(window.DshPreview && window.DshPreview.close){ window.DshPreview.close(); return; } }catch(e){} history.length>1 ? history.back() : window.close(); }',
    '  // 右滑返回：从左侧边缘向右滑超过阈值就关闭；系统返回键由原生层处理。',
    '  var sx=0, sy=0, tracking=false;',
    '  document.addEventListener("touchstart", function(e){ var t=e.touches[0]; sx=t.clientX; sy=t.clientY; tracking = sx < 60; }, {passive:true});',
    '  document.addEventListener("touchend", function(e){ if(!tracking) return; tracking=false; var t=e.changedTouches[0]; var dx=t.clientX-sx, dy=t.clientY-sy; if(dx>60 && Math.abs(dx)>Math.abs(dy)*1.5) closeIt(); }, {passive:true});',
    '  function purge(html){',
    '    var D = L.DOMPurify;',
    '    return D ? (typeof D.sanitize==="function" ? D.sanitize(html) : D(html)) : html;',
    '  }',
    '  function renderFile(){',
    '    try {',
    '      if (MD && L.markdownit) {',
    '        var mdTool = new L.markdownit({ html:false, linkify:true, breaks:false, highlight:function(str,lang){',
    '          if (lang && L.hljs && L.hljs.getLanguage(lang)) {',
    '            try { return L.hljs.highlight(str,{language:lang,ignoreIllegals:true}).value; } catch(e){}',
    '          }',
    '          return "";',
    '        }});',
    '        document.getElementById("pv-out").innerHTML = purge(mdTool.render(CONTENT));',
    '      } else {',
    '        var escaped = String(CONTENT).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");',
    '        var highlighted = escaped;',
    '        if (L.hljs) {',
    '          try {',
    '            var r = (LANG && L.hljs.getLanguage(LANG))',
    '              ? L.hljs.highlight(CONTENT,{language:LANG,ignoreIllegals:true})',
    '              : L.hljs.highlightAuto(CONTENT);',
    '            highlighted = r.value;',
    '          } catch(e){}',
    '        }',
    '        // 行号按内容换行数生成，与代码同一行高；gutter 只放数字，不拼用户输入。',
    '        var n = String(CONTENT).split("\\n").length;',
    '        var gutter = "";',
    '        for (var i=1;i<=n;i++) gutter += i + (i<n ? "\\n" : "");',
    '        document.getElementById("pv-out").innerHTML = "<div class=pv-code-wrap><pre class=pv-gutter>" + gutter + "</pre><pre class=pv-code><code>" + purge(highlighted) + "</code></pre></div>";',
    '      }',
    '    } catch(e) {',
    '      document.getElementById("pv-out").textContent = CONTENT;',
    '    }',
    '  }',
    '  function esc(s){ return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;"); }',
    '  function renderDiff(){',
    '    var out = document.getElementById("pv-out");',
    '    out.textContent = "加载 diff…";',
    '    fetch(DIFF_URL, {credentials:"same-origin"}).then(function(r){ if(!r.ok) throw new Error("HTTP "+r.status); return r.json(); }).then(function(d){',
    '      if (d.kind !== "text" || !d.hunks || !d.hunks.length) { out.textContent = "该文件没有可显示的文本 diff"; return; }',
    '      var parts = [];',
    '      for (var i=0;i<d.hunks.length;i++){',
    '        var h=d.hunks[i];',
    '        var head="@@ -"+h.oldStart+","+h.oldLines+" +"+h.newStart+","+h.newLines+" @@";',
    '        var body=h.lines.join("\\n");',
    '        var html;',
    '        if (L.hljs) { try { html=L.hljs.highlight(head+"\\n"+body,{language:"diff",ignoreIllegals:true}).value; } catch(e){ html=esc(head+"\\n"+body); } }',
    '        else html=esc(head+"\\n"+body);',
    '        parts.push("<div class=pv-hunk><div class=pv-hunk-head>"+esc(head)+"</div><pre class=pv-diff><code>"+purge(html)+"</code></pre></div>");',
    '      }',
    '      out.innerHTML = parts.join("");',
    '      if (d.coarse) { out.innerHTML += "<div class=pv-note>差异过大，按整行替换显示</div>"; }',
    '    }).catch(function(e){ out.textContent = "diff 加载失败："+e.message; });',
    '  }',
    '  function setMode(m){',
    '    var fb=document.getElementById("pv-tab-file");',
    '    var db=document.getElementById("pv-tab-diff");',
    '    if(fb) fb.className = m==="file" ? "pv-tab on" : "pv-tab";',
    '    if(db) db.className = m==="diff" ? "pv-tab on" : "pv-tab";',
    '    if(m==="file") renderFile(); else renderDiff();',
    '  }',
    '  if (HAS_DIFF) {',
    '    var fb=document.getElementById("pv-tab-file");',
    '    var db=document.getElementById("pv-tab-diff");',
    '    if(fb) fb.addEventListener("click", function(){ setMode("file"); });',
    '    if(db) db.addEventListener("click", function(){ setMode("diff"); });',
    '  }',
    '  if (HAS_DIFF) { setMode("diff"); }',
    '  else if (L.markdownit || L.hljs || L.DOMPurify) renderFile();',
    '  else document.getElementById("pv-out").textContent = CONTENT;',
    '  done();',
    '})();',
  ].join('\n');
}

const PREVIEW_CSS = [
  ':root{--pv-bg:#191919;--pv-surface:#1f1f1f;--pv-code:#161616;--pv-line:rgba(255,255,255,.09);',
  '--pv-fg:#f0eded;--pv-fg2:#bdb6b8;--pv-fg3:#928a8c;--pv-accent:#d97757;--pv-accent-ink:#e6906a;',
  '--pv-add-bg:rgba(126,231,135,.10);--pv-add:#7ee787;--pv-del-bg:rgba(255,148,146,.10);--pv-del:#ff9492}',
  '*{box-sizing:border-box}',
  'html,body{margin:0;padding:0;background:var(--pv-bg);color:var(--pv-fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}',
  // 顶栏用普通流布局；原生 WebView topMargin 已让出状态栏，CSS 不再重复避让。
  '.pv-bar{display:flex;align-items:center;gap:12px;height:56px;padding:0 12px;background:var(--pv-surface);border-bottom:1px solid var(--pv-line)}',
  '.pv-heading{flex:1 1 auto;min-width:0}',
  '.pv-title{display:block;font-size:15px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.pv-sub{display:block;font-size:12px;color:var(--pv-fg3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.pv-seg{display:flex;flex:0 0 auto;padding:2px;border:1px solid var(--pv-line);border-radius:999px;background:var(--pv-bg)}',
  '.pv-tab{min-width:56px;height:44px;border:0;border-radius:999px;background:transparent;color:var(--pv-fg3);font-size:12px;cursor:pointer}',
  '.pv-tab.on{background:rgba(217,119,87,.14);color:var(--pv-accent-ink);font-weight:600}',
  // 左右留白对齐 app-v3 的 --sp-4（16px）；上下保持 0，状态栏避让仍由原生 WebView topMargin 处理。
  '.pv-body{padding:0 16px}',
  '.pv-out{overflow-wrap:anywhere}',
  '.pv-out pre{padding:12px;margin:0;background:var(--pv-code);border-radius:8px;overflow-x:auto;font:12.5px/1.5 ui-monospace,Menlo,Consolas,monospace}',
  '.pv-out code{font-family:inherit}',
  // 代码视图：行号栏固定在左，代码横向滚动，行高与行号一致才对得上行。
  '.pv-code-wrap{display:flex;align-items:flex-start;min-height:100%;background:var(--pv-code)}',
  '.pv-code-wrap pre{margin:0;padding:12px 0 34px;background:transparent;border-radius:0;overflow:visible;font:13px/23px ui-monospace,Menlo,Consolas,monospace}',
  '.pv-code-wrap pre.pv-gutter{flex:0 0 46px;padding-right:12px;text-align:right;color:var(--pv-fg3);user-select:none}',
  '.pv-code-wrap pre.pv-code{flex:1 1 auto;min-width:0;padding-left:12px;overflow-x:auto;white-space:pre;color:#ccc6c7}',
  '.pv-out h1,.pv-out h2,.pv-out h3{line-height:1.3}',
  '.pv-out a{color:var(--pv-accent-ink)}',
  '.pv-out table{border-collapse:collapse}',
  '.pv-out td,.pv-out th{border:1px solid var(--pv-line);padding:4px 8px}',
  // highlight.js 只产出 hljs-* 类名，颜色必须在这里内联定义。深色取设计稿 token。
  '.hljs{color:#ccc6c7;background:transparent}',
  '.hljs-keyword,.hljs-doctag,.hljs-template-tag,.hljs-template-variable,.hljs-type,.hljs-meta .hljs-keyword{color:#e6906a}',
  '.hljs-title,.hljs-title.class_,.hljs-title.function_{color:#ebe5e6}',
  '.hljs-attr,.hljs-attribute,.hljs-literal,.hljs-meta,.hljs-number,.hljs-operator,.hljs-variable{color:#d6a15f}',
  '.hljs-string,.hljs-regexp,.hljs-meta .hljs-string{color:#8fb8a8}',
  '.hljs-built_in,.hljs-symbol{color:#e6906a}',
  '.hljs-comment,.hljs-code,.hljs-formula{color:#8b8385}',
  '.hljs-name,.hljs-quote,.hljs-selector-tag{color:#8fb8a8}',
  '.hljs-section{color:#e6906a;font-weight:bold}',
  '.hljs-bullet{color:#d6a15f}',
  '.hljs-emphasis{font-style:italic}',
  '.hljs-strong{font-weight:bold}',
  '.pv-hunk{margin:0}',
  '.pv-hunk-head{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:var(--pv-accent-ink);background:rgba(217,119,87,.14);padding:8px 12px}',
  '.pv-out pre.pv-diff{padding:0 12px;background:transparent;border-radius:0;font:13px/23px ui-monospace,Menlo,Consolas,monospace;white-space:pre}',
  '.pv-diff .hljs-addition{background:var(--pv-add-bg);color:var(--pv-add);display:inline-block;width:100%}',
  '.pv-diff .hljs-deletion{background:var(--pv-del-bg);color:var(--pv-del);display:inline-block;width:100%}',
  '.pv-note{color:var(--pv-fg3);font-size:12px;padding:8px 12px}',
].join('');
