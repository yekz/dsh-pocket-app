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
 * @param {string} [opts.diffUrl] diff 代理端点 URL；给了就显示「看文件 / 看 diff」切换。
 * @returns {string} 完整 HTML 文档
 */
export function buildPreviewHtml({ vendorJs = '', name = '', content = '', diffUrl = '' } = {}) {
  const md = isMarkdown(name);
  const title = htmlText(name || '产物预览');
  const contentJson = scriptJson(content);
  const diffUrlJson = scriptJson(diffUrl || '');
  const hasDiff = typeof diffUrl === 'string' && diffUrl.length > 0;
  // 顶栏避让：原生会注入 --pv-safe-top（系统状态栏高度）。这里给默认值兜底，
  // 并额外留一条 header 的高度，保证内容不被顶栏压住。
  const modeBar = hasDiff
    ? '<div class="pv-mode" id="pv-mode"><button id="pv-tab-file" class="pv-tab on" type="button">看文件</button><button id="pv-tab-diff" class="pv-tab" type="button">看 diff</button></div>'
    : '';
  return '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
    + '<title>' + title + '</title>'
    + '<style>' + PREVIEW_CSS + '</style>'
    + '</head><body>'
    + '<header class="pv-bar"><span class="pv-title">' + title + '</span></header>'
    + modeBar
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
    '        document.getElementById("pv-out").innerHTML = "<pre class=pv-code><code>" + purge(highlighted) + "</code></pre>";',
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
    '  if (L.markdownit || L.hljs || L.DOMPurify) renderFile();',
    '  else document.getElementById("pv-out").textContent = CONTENT;',
    '  done();',
    '})();',
  ].join('\n');
}

const PREVIEW_CSS = [
  ':root{--pv-safe-top:env(safe-area-inset-top,0px)}',
  '*{box-sizing:border-box}',
  'html,body{margin:0;padding:0;background:#fff;color:#1a1a1a;font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}',
  '.pv-bar{position:fixed;top:0;left:0;right:0;z-index:10;display:flex;align-items:center;justify-content:space-between;',
  '  height:calc(44px + var(--pv-safe-top));padding:var(--pv-safe-top) 12px 0;background:#f7f7f5;border-bottom:1px solid #e5e5e2}',
  '.pv-title{font-size:14px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:70%}',
  '.pv-mode{position:fixed;top:calc(44px + var(--pv-safe-top));left:0;right:0;z-index:9;display:flex;',
  '  gap:8px;padding:8px 12px;background:#f7f7f5;border-bottom:1px solid #e5e5e2}',
  '.pv-tab{border:1px solid #d9d9d5;background:#fff;color:#555;border-radius:16px;padding:5px 16px;font-size:13px;cursor:pointer}',
  '.pv-tab.on{background:#c15b3f;color:#fff;border-color:#c15b3f}',
  // 左右/底留白去掉：代码与正文贴边；顶部保留 safe-top 避让手机状态栏。
  '.pv-body{padding:calc(60px + var(--pv-safe-top)) 0 0}',
  '.pv-mode ~ .pv-body{padding-top:calc(104px + var(--pv-safe-top))}',
  '.pv-out{overflow-wrap:anywhere}',
  '.pv-out pre{padding:12px;background:#f6f6f4;border-radius:8px;overflow-x:auto;font:12.5px/1.5 ui-monospace,Menlo,Consolas,monospace}',
  '.pv-out code{font-family:inherit}',
  '.pv-out h1,.pv-out h2,.pv-out h3{line-height:1.3}',
  '.pv-out a{color:#c15b3f}',
  '.pv-out table{border-collapse:collapse}',
  '.pv-out td,.pv-out th{border:1px solid #ddd;padding:4px 8px}',
  // highlight.js github 主题 token 着色：库只产出 hljs-* 类名，样式必须内联才有高亮。
  '.hljs{color:#24292e;background:transparent}',
  '.hljs-keyword,.hljs-doctag,.hljs-template-tag,.hljs-template-variable,.hljs-type,.hljs-meta .hljs-keyword{color:#d73a49}',
  '.hljs-title,.hljs-title.class_,.hljs-title.function_{color:#6f42c1}',
  '.hljs-attr,.hljs-attribute,.hljs-literal,.hljs-meta,.hljs-number,.hljs-operator,.hljs-variable{color:#005cc5}',
  '.hljs-string,.hljs-regexp,.hljs-meta .hljs-string{color:#032f62}',
  '.hljs-built_in,.hljs-symbol{color:#e36209}',
  '.hljs-comment,.hljs-code,.hljs-formula{color:#6a737d}',
  '.hljs-name,.hljs-quote,.hljs-selector-tag{color:#22863a}',
  '.hljs-section{color:#005cc5;font-weight:bold}',
  '.hljs-bullet{color:#735c0f}',
  '.hljs-emphasis{font-style:italic}',
  '.hljs-strong{font-weight:bold}',
  '.pv-code{white-space:pre}',
  '.pv-hunk{margin:0 0 14px}',
  '.pv-hunk-head{font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:#8a7f70;padding:2px 4px}',
  '.pv-diff{white-space:pre}',
  '.pv-diff .hljs-addition{background:#e6ffed;color:#22863a;display:inline-block;width:100%}',
  '.pv-diff .hljs-deletion{background:#ffeef0;color:#b31d28;display:inline-block;width:100%}',
  '.pv-note{color:#8a7f70;font-size:12px;padding:4px 0}',
  'body.dark,body[data-theme=dark]{background:#1c1c1c;color:#e8e8e8}',
  '@media (prefers-color-scheme:dark){html,body{background:#1c1c1c;color:#e8e8e8}.pv-bar,.pv-mode{background:#262626;border-color:#333}.pv-tab{background:#333;color:#ddd;border-color:#444}.pv-tab.on{background:#c15b3f;color:#fff}.pv-out pre{background:#262626}.pv-diff .hljs-addition{background:#183d24;color:#7ee787}.pv-diff .hljs-deletion{background:#4a1d24;color:#ff9492}}',
].join('');

export const PREVIEW_VENDOR_PATH = '/__dsh-pocket/preview-vendor.js';
