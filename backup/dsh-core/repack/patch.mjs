// 给 dsh-client-ui-workspace/lib/client.js 打「行内任务进度 + 子代理树」补丁。
// 取数逻辑在 sidebar-progress.js（唯一实现，测试直接 import 它），这里只做注入与渲染装配。
// 设计口径见 design/app-design/archive/progress-tree/proto/02-inline.html
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const here = import.meta.dirname;
const work = process.argv[2] ?? path.resolve(here, '../work');
const srcPath = path.join(work, 'client.js.current');
const outPath = path.join(work, 'client.js.patched');
const raw = fs.readFileSync(srcPath, 'utf8');

/** 断言锚点唯一，DSH 升级导致错位时立刻失败 */
function once(haystack, needle, label) {
  const first = haystack.indexOf(needle);
  if (first < 0) throw new Error(`锚点缺失: ${label}`);
  if (haystack.indexOf(needle, first + 1) >= 0) throw new Error(`锚点重复(>1): ${label}`);
  return first;
}

// ---------- 1. 取数逻辑：从唯一实现文件读入，去掉 ESM 出口 ----------
const logicSource = fs
  .readFileSync(path.join(here, 'sidebar-progress.js'), 'utf8')
  .replace(/^export /gm, '')
  .replace(/^import .*$/gm, '');

// ---------- 2. 渲染与样式（只在 bundle 内用的部分） ----------
// 品牌 SVG 数据与安卓壳、网页壳共用同一份。整段内联：fill、渐变、currentColor 全在原 SVG 里，
// 只抽 path 会把品牌色和渐变抹平，图标就变成一色剪影。侧栏渲染是同步的，也不适合运行时再发请求。
const brandMarks = JSON.parse(fs.readFileSync(path.resolve(here, '../../../app/src/brand-marks.json'), 'utf8'));
const brandData = {};
for (const [key, entry] of Object.entries(brandMarks)) {
  if (typeof entry.svg !== 'string' || entry.svg === '') continue;
  brandData[key] = { vb: entry.viewBox, svg: entry.svg };
}
const brandDataLiteral = JSON.stringify(brandData);

const renderSource = String.raw`
function dspEnsureStyle(){if(typeof document==='undefined')return;if(document.querySelector('style[data-dsh-session-progress]')!==null)return;const style=document.createElement('style');style.setAttribute('data-dsh-session-progress','true');style.textContent='.dspSessionRow{position:relative;display:grid!important;grid-template-columns:0px minmax(0,1fr) auto;align-items:center;gap:0!important;height:auto!important;min-height:32px;padding-block:2px!important;padding-inline-end:8px!important}.dspSessionRow>[class$=_slot]{grid-column:1;grid-row:1;overflow:hidden}.dspSessionRow .dsham_starSlot{display:none!important}.dspSessionRow>[class$=_title]{grid-column:2;grid-row:1;min-width:0}.dspSessionRow>[class$=_rowResting]{grid-column:3;grid-row:1;display:flex;align-items:center;gap:6px;padding-inline-end:22px}.dspSessionRow>[class$=_rowActions]{position:absolute;inset-inline-end:8px;top:4px;height:28px;align-items:center;gap:13px;z-index:2}.dspSessionRow [data-forge-row-worktree],.dspSessionRow [data-forge-row-change]{flex:none;display:inline-flex;align-items:center}.dspExtras{grid-column:1/-1;grid-row:2;min-width:0;display:flex;flex-direction:column;gap:2px;padding-inline-start:calc(0px + var(--dsh-sidebar-label-gap));padding-block-end:2px}.dspMeta{display:flex;align-items:center;gap:5px;font-size:11.5px;line-height:15px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden}.dspMeta b{font-weight:600;color:var(--dsw-alias-label-secondary)}.dspMeta .dspDotSep{flex:none;width:2px;height:2px;border-radius:1px;background:var(--dsw-alias-label-caption)}.dspIco{flex:none;width:11px;height:11px;color:var(--dsw-alias-label-caption)}.dspCount{display:inline-flex;align-items:center;gap:3px}.dspModel{display:inline-flex;align-items:center;gap:4px}.dspBrand{display:inline-flex;align-items:center;justify-content:center;width:13px;height:13px;border-radius:3px;color:#fff;font-size:9px;font-weight:700;line-height:1;letter-spacing:0}.dspBrandSvg{background:transparent!important;color:var(--dsw-alias-label-secondary)}.dspBrandSvg svg{display:block}.dspAsk{display:inline-flex;align-items:center;gap:3px;color:var(--dsw-alias-state-error-primary);font-weight:600}.dspAskTri{display:inline-block;width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-bottom:7px solid currentColor}.dspBar{display:flex;gap:2px;height:3px;align-items:stretch;margin-top:2px}.dspSeg{flex:1 1 0;min-width:3px;border-radius:2px;background:var(--dsw-alias-interactive-bg-hover)}.dspSeg[data-s=done]{background:#29C258}.dspSeg[data-s=now]{background:#D97757}.dspSeg[data-s=blocked]{background:var(--dsw-alias-state-error-primary,#E03131)}.dspBar.dspCont{gap:0;border-radius:2px;overflow:hidden}.dspCont .dspSeg{border-radius:0}.dspTree{display:flex;flex-direction:column;margin-top:1px;overflow:hidden}.dspNode{display:flex;align-items:center;gap:5px;font-size:11.5px;line-height:18px;color:var(--dsw-alias-label-secondary);min-width:0;cursor:pointer;border-radius:4px;padding-inline-end:2px}.dspNode:hover{background:var(--dsw-alias-interactive-bg-hover)}.dspElbow{flex:none;width:10px;height:18px;border-left:1px solid var(--dsw-alias-label-caption);position:relative;margin-inline-start:4px}.dspNode:last-child .dspElbow{border-left:0;background-image:linear-gradient(var(--dsw-alias-label-caption),var(--dsw-alias-label-caption));background-size:1px 50%;background-position:left top;background-repeat:no-repeat}.dspElbow:after{content:"";position:absolute;left:0;top:50%;width:8px;border-top:1px solid var(--dsw-alias-label-caption)}.dspPulse{flex:none;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-business-primary)}.dspName{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dspDur{flex:none;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);font-size:11px}';document.head.appendChild(style)}

const DSP_BRANDS=__DSP_BRANDS__;

/**
 * 品牌图标：有 mark 就 innerHTML 塞整段 SVG（保留 fill 与渐变），没有退首字母色块。
 * SVG 是构建期内联的静态资源，不含用户输入，这里没有注入面。
 */
function dspBrandGlyph(provider,model){const key=dspBrandKey(provider,model);const mark=DSP_BRANDS[key];if(mark===void 0)return dspH('span',{className:'dspBrand',style:{backgroundColor:dspBrandColor(provider,model)},'aria-hidden':true},'brand-fallback',dspBrandLetter(provider,model));const vb=mark.vb.join(' ');return dspH('span',{className:'dspBrand dspBrandSvg','aria-hidden':true,dangerouslySetInnerHTML:{__html:'<svg viewBox="'+vb+'" width="13" height="13">'+mark.svg+'</svg>'}},'brand')}

function dspBrandColor(provider,model){const raw=(provider===void 0?'':String(provider))+'/'+(model===void 0?'':String(model));const key=raw.toLowerCase();if(key.indexOf('deepseek')>=0)return '#4D6BFE';if(key.indexOf('claude')>=0||key.indexOf('anthropic')>=0)return '#D97757';if(key.indexOf('openai')>=0||key.indexOf('gpt')>=0)return '#10A37F';if(key.indexOf('gemini')>=0||key.indexOf('google')>=0)return '#4285F4';if(key.indexOf('qwen')>=0||key.indexOf('aliyun')>=0)return '#615CED';if(key.indexOf('glm')>=0||key.indexOf('zhipu')>=0)return '#3859FF';if(key.indexOf('kimi')>=0||key.indexOf('moonshot')>=0)return '#1F1F1F';if(key.indexOf('doubao')>=0||key.indexOf('bytedance')>=0||key.indexOf('volcengine')>=0)return '#325AB4';if(key.indexOf('hunyuan')>=0||key.indexOf('tencent')>=0)return '#0052D9';if(key.indexOf('ernie')>=0||key.indexOf('baidu')>=0)return '#2932E1';if(key.indexOf('workbuddy')>=0)return '#3F7A5A';return '#6F6B62'}

function dspBrandLetter(provider,model){const source=(provider!==void 0&&String(provider)!=='')?String(provider):String(model===void 0?'':model);const cleaned=source.replace(/^[^A-Za-z]+/,'');return cleaned===''?'?':cleaned.charAt(0).toUpperCase()}

function dspIcon(kind){const common={className:'dspIco',viewBox:'0 0 11 11',width:11,height:11,focusable:'false','aria-hidden':'true',key:'ico'};if(kind==='list'){return dspH('svg',{...common,fill:'none',stroke:'currentColor',strokeWidth:1.2,strokeLinecap:'round'},void 0,[dspH('path',{d:'M1.5 2.5h8',key:'a'}),dspH('path',{d:'M1.5 5.5h8',key:'b'}),dspH('path',{d:'M1.5 8.5h5',key:'c'})])}return dspH('svg',{...common,fill:'currentColor'},void 0,[dspH('circle',{cx:5.5,cy:2.6,r:1.5,key:'a'}),dspH('circle',{cx:2.4,cy:8.4,r:1.5,key:'b'}),dspH('circle',{cx:8.6,cy:8.4,r:1.5,key:'c'})])}

function dspBar(prog){const total=prog.total;if(!(total>0))return null;const continuous=total>14;const segments=[];for(let i=0;i<total;i++){const state=prog.states!==void 0&&prog.states[i]!==void 0?prog.states[i]:i<prog.done?'done':i<prog.done+prog.active?'now':'todo';segments.push(dspH('span',{className:'dspSeg','data-s':state},'seg'+i))}return dspH('div',{className:continuous?'dspBar dspCont':'dspBar'},'bar',segments)}

function dspExtras(prog,now,onOpen){try{dspEnsureStyle();const children=[];const meta=[];if(prog.ask)meta.push(dspH('span',{className:'dspAsk'},'meta-ask',[dspH('i',{className:'dspAskTri'},'ask-tri'),'等你回答']));meta.push(dspH('span',{className:'dspCount'},'meta-task',[dspIcon('list'),dspH('b',{className:'dspNum'},'task-num',prog.done+'/'+prog.total)]));meta.push(dspH('span',{className:'dspCount'},'meta-sub',[dspIcon('dots'),dspH('b',{className:'dspNum'},'sub-num',prog.subs.length+'/'+prog.subTotal)]));if(prog.model!==void 0&&prog.model!==null){const shortName=dspShortModel(prog.model.model);if(shortName!==''){meta.push(dspH('span',{className:'dspModel'},'meta-model',[dspBrandGlyph(prog.model.provider,prog.model.model),dspH('b',{className:'dspNum'},'model-num',shortName)]))}}if(meta.length>0){const metaChildren=[];for(let i=0;i<meta.length;i++){if(i>0)metaChildren.push(dspH('span',{className:'dspDotSep','aria-hidden':true},'meta-dot'+i));metaChildren.push(meta[i])}children.push(dspH('div',{className:'dspMeta'},'meta',metaChildren))}const bar=dspBar(prog);if(bar!==null)children.push(bar);if(prog.subs.length>0){const rows=prog.subs.map(function(sub,index){const elapsed=dspElapsedMs(sub,now);const clock=elapsed>=0?dspH('span',{className:'dspDur'},'dur'+index,dspDurText(elapsed)):null;return dspH('div',{className:'dspNode',role:'button',tabIndex:0,title:sub.name,onClick:function(event){event.stopPropagation();onOpen(sub.id)},onKeyDown:function(event){if(event.key!=='Enter'&&event.key!==' ')return;event.preventDefault();event.stopPropagation();onOpen(sub.id)}},'node'+index,[dspH('span',{className:'dspElbow','aria-hidden':true},'elbow'+index),dspH('span',{className:'dspPulse','aria-hidden':true},'pulse'+index),dspH('span',{className:'dspName'},'name'+index,sub.name),clock])});children.push(dspH('div',{className:'dspTree'},'tree',rows))}return dspH('div',{className:'dspExtras'},'extras',children)}catch(error){return null}}
`;


// jsx/jsxs 的签名是 (type, props, key)，children 必须放进 props；本文件统一用 dspH 映射成 createElement。
// 直接按 jsx 的三段式写法把 children 当第四个参数传，children 会被丢弃，界面上只剩空壳。
const jsxShim =
  'function dspH(type,props,key,children){const p=props===void 0?{}:props;if(key!==void 0&&p.key===void 0)p.key=key;return children===void 0?react.createElement(type,p):react.createElement(type,p,children)}';
const renderFixed = renderSource
  .replaceAll('(0,react_jsx_runtime.jsxs)', 'dspH')
  .replaceAll('(0,react_jsx_runtime.jsx)', 'dspH')
  .replace('__DSP_BRANDS__', brandDataLiteral);

// 补丁版本号：应用脚本按它判定「已打过的是本版还是旧版」。
// 3 版把首字母色块换成内联品牌 SVG；2 版没有图标，必须重打。
const PATCH_REVISION = 'const dspPatchRevision=3;';
const helpers = `\n${jsxShim}\n${PATCH_REVISION}\n${logicSource}\n${renderFixed}\n`;

// ---------- 3. 注入辅助函数（放在 sessionNode 定义前） ----------
const sessionNodeAnchor = 'function sessionNode(s,list,statuses,pinned,archived){';
const anchorAt = once(raw, sessionNodeAnchor, 'sessionNode 定义');
let patched = raw.slice(0, anchorAt) + helpers + raw.slice(anchorAt);

// ---------- 4. sessionNode 返回值挂进度 ----------
const returnAnchor = 'return{id:s.id,title:sessionTitle(s),';
once(patched, returnAnchor, 'sessionNode return');
patched = patched.replace(
  returnAnchor,
  'const _dshProg=dspProgressOf(s,list,statuses,visiblePendingKind);return{..._dshProg===void 0?{}:{_dshProg},id:s.id,title:sessionTitle(s),'
);

// ---------- 5/6. 只在 SessionNodeItem 函数体范围内改行结构 ----------
const itemStart = patched.indexOf('function SessionNodeItem(');
if (itemStart < 0) throw new Error('锚点缺失: SessionNodeItem 定义');
const itemEnd = patched.indexOf('function ', itemStart + 30);
if (itemEnd < 0) throw new Error('锚点缺失: SessionNodeItem 结束');
const head = patched.slice(0, itemStart);
let body = patched.slice(itemStart, itemEnd);
const tail = patched.slice(itemEnd);

const clsxAnchor = 'className:clsx(Rows_module_css_default.sessionRow,';
once(body, clsxAnchor, '会话行 className');
body = body.replace(
  clsxAnchor,
  'className:clsx(Rows_module_css_default.sessionRow,row._dshProg!==void 0&&`dspSessionRow`,'
);

const childrenAnchor = 'children:[(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.slot';
once(body, childrenAnchor, '会话行 children 起点');
body = body.replace(
  childrenAnchor,
  'children:[row._dshProg!==void 0&&dspExtras(row._dshProg,now,onOpen),(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.slot'
);

patched = head + body + tail;

// ---------- 7. 自检 ----------
const checks = [
  ['取数逻辑已注入', patched.includes('function dspProgressOf(summary, list, statuses, resolvePending)')],
  ['sessionNode 已挂 _dshProg', patched.includes('const _dshProg=dspProgressOf(s,list,statuses,visiblePendingKind);')],
  ['会话行 class 已加', patched.includes('row._dshProg!==void 0&&`dspSessionRow`')],
  ['行内块已插入', patched.includes('row._dshProg!==void 0&&dspExtras(row._dshProg,now,onOpen)')],
  ['样式注入已内置', patched.includes('style[data-dsh-session-progress]')],
  ['首列已收成 0', patched.includes('grid-template-columns:0px minmax(0,1fr) auto')],
  ['收藏按钮已隐藏', patched.includes('.dspSessionRow .dsham_starSlot{display:none!important}')],
  ['注入 CSS 不碰哈希类', !patched.slice(patched.indexOf('function dspEnsureStyle'), patched.indexOf('function dspExtras') === -1 ? undefined : patched.indexOf('function dspExtras')).includes('.sessionRow')],
  ['没有残留 export', !/^export /m.test(patched.slice(anchorAt, anchorAt + logicSource.length + 200))],
  ['补丁版本号已写入', patched.includes(PATCH_REVISION)],
  ['品牌数据已内联', patched.includes('const DSP_BRANDS={') && patched.includes('"deepseek"')],
  ['品牌图标走 SVG 渲染', patched.includes('function dspBrandGlyph(') && patched.includes('dspBrandGlyph(prog.model.provider')],
  ['受阻段位色已内置', patched.includes('.dspSeg[data-s=blocked]')],
  ['行结构走 class 后缀钩子', patched.includes('[class$=_rowResting]') && patched.includes('[class$=_rowActions]')],
  ['工作树徽标不被压扁', patched.includes('[data-forge-row-worktree]')],
  ['Timeline 取数已注入', patched.includes('function dspTimelineLeaves(value)')],
  ['段位按任务位置取状态', patched.includes('prog.states!==void 0')],
];
for (const [label, ok] of checks) {
  if (!ok) throw new Error(`自检失败: ${label}`);
}

// 语法自检：写临时文件用 node --check 解析（只解析不执行）
const checkPath = path.join(work, 'client.js.syntaxcheck.js');
fs.writeFileSync(checkPath, patched, 'utf8');
const check = spawnSync(process.execPath, ['--check', checkPath], { encoding: 'utf8' });
fs.unlinkSync(checkPath);
if (check.status !== 0) {
  throw new Error(`语法自检失败: ${(check.stderr ?? '').split('\n').slice(0, 6).join('\n')}`);
}

fs.writeFileSync(outPath, patched, 'utf8');
console.log('语法自检: node --check 通过');
console.log(`原文件 chars=${raw.length} sha256=${crypto.createHash('sha256').update(raw).digest('hex')}`);
console.log(`补丁后 chars=${patched.length} sha256=${crypto.createHash('sha256').update(patched).digest('hex')}`);
console.log(`输出 ${outPath}`);
