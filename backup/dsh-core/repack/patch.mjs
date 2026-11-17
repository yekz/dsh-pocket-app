// 给 dsh-client-ui-workspace/lib/client.js 打「行内任务进度 + 子代理树」补丁。
// 取数逻辑在 sidebar-progress.js（唯一实现，测试直接 import 它），这里只做注入与渲染装配。
// 设计口径见 E:\projects\dsh-pocket\.huashu-design\proto\02-inline.html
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
const renderSource = String.raw`
function dspEnsureStyle(){if(typeof document==='undefined'||document.querySelector('style[data-dsh-session-progress]')!==null)return;const style=document.createElement('style');style.setAttribute('data-dsh-session-progress','true');style.textContent='.sessionRow.dspSessionRow{flex-wrap:wrap!important;height:auto!important;min-height:32px;padding-block:3px;align-content:center}.dspExtras{order:9;flex:1 0 100%;min-width:0;display:flex;flex-direction:column;gap:3px;padding-inline-start:calc(16px + var(--dsh-sidebar-label-gap))}.dspMeta{display:flex;align-items:center;gap:6px;font-size:11px;line-height:14px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden}.dspMeta b{font-weight:600;color:var(--dsw-alias-label-secondary)}.dspAsk{display:inline-flex;align-items:center;gap:3px;color:var(--dsw-alias-state-error-primary);font-weight:600}.dspAsk i{display:inline-block;width:0;height:0;border-left:4px solid transparent;border-right:4px solid transparent;border-bottom:7px solid currentColor}.dspBar{display:flex;gap:2px;height:3px;align-items:stretch}.dspSeg{flex:1 1 0;min-width:3px;border-radius:2px;background:var(--dsw-alias-interactive-bg-hover)}.dspSeg[data-s=done]{background:#29C258}.dspSeg[data-s=now]{background:var(--dsw-alias-state-business-primary)}.dspBar.dspCont{gap:0;border-radius:2px;overflow:hidden}.dspCont .dspSeg{border-radius:0}.dspTree{display:flex;flex-direction:column;gap:1px}.dspNode{display:flex;align-items:center;gap:5px;font-size:11px;line-height:15px;color:var(--dsw-alias-label-secondary);min-width:0;cursor:pointer;border-radius:4px}.dspNode:hover{background:var(--dsw-alias-interactive-bg-hover)}.dspElbow{flex:none;width:9px;height:12px;border-left:1px solid var(--dsw-alias-label-caption);border-bottom:1px solid var(--dsw-alias-label-caption);border-bottom-left-radius:3px;margin-left:3px}.dspPulse{flex:none;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-business-primary)}.dspName{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.dspDur{margin-left:auto;flex:none;font-size:10px;color:var(--dsw-alias-label-caption);font-variant-numeric:tabular-nums;padding-inline-start:6px}';document.head.appendChild(style)}
function dspBar(prog){const total=prog.total;if(!(total>0))return null;const continuous=total>14;const segments=[];for(let i=0;i<total;i++){const state=i<prog.done?'done':i<prog.done+prog.active?'now':'todo';segments.push((0,react_jsx_runtime.jsx)('span',{className:'dspSeg','data-s':state},'seg'+i))}return (0,react_jsx_runtime.jsx)('div',{className:continuous?'dspBar dspCont':'dspBar'},segments)}
function dspExtras(prog,now,onOpen){try{dspEnsureStyle();const children=[];const meta=[];if(prog.ask)meta.push((0,react_jsx_runtime.jsx)('span',{className:'dspAsk'},'meta-ask',[(0,react_jsx_runtime.jsx)('i',{},'ask-tri'),'等你回答']));if(prog.total>=0)meta.push((0,react_jsx_runtime.jsxs)('span',{},'meta-task',['任务 ',(0,react_jsx_runtime.jsx)('b',{},'task-num',prog.done+'/'+prog.total)]));if(prog.subTotal>=0)meta.push((0,react_jsx_runtime.jsxs)('span',{},'meta-sub',['子代理 ',(0,react_jsx_runtime.jsx)('b',{},'sub-num',prog.subs.length+'/'+prog.subTotal)]));if(prog.model!==void 0&&prog.model!==null){const shortName=dspShortModel(prog.model.model);if(shortName!=='')meta.push((0,react_jsx_runtime.jsxs)('span',{},'meta-model',['模型 ',(0,react_jsx_runtime.jsx)('b',{},'model-num',shortName)]))}if(meta.length>0){const metaChildren=[];for(let i=0;i<meta.length;i++){if(i>0)metaChildren.push((0,react_jsx_runtime.jsx)('span',{'aria-hidden':true},'meta-dot'+i,'·'));metaChildren.push(meta[i])}children.push((0,react_jsx_runtime.jsx)('div',{className:'dspMeta'},'meta',metaChildren))}const bar=dspBar(prog);if(bar!==null)children.push(bar);if(prog.subs.length>0){const rows=prog.subs.map(function(sub,index){const elapsed=dspElapsedMs(sub,now);const clock=elapsed>=0?(0,react_jsx_runtime.jsx)('span',{className:'dspDur'},'dur'+index,dspDurText(elapsed)):null;return (0,react_jsx_runtime.jsxs)('div',{className:'dspNode',role:'button',tabIndex:0,title:sub.name,onClick:function(event){event.stopPropagation();onOpen(sub.id)},onKeyDown:function(event){if(event.key!=='Enter'&&event.key!==' ')return;event.preventDefault();event.stopPropagation();onOpen(sub.id)}},'node'+index,[(0,react_jsx_runtime.jsx)('span',{className:'dspElbow','aria-hidden':true},'elbow'+index),(0,react_jsx_runtime.jsx)('span',{className:'dspPulse','aria-hidden':true},'pulse'+index),(0,react_jsx_runtime.jsx)('span',{className:'dspName'},'name'+index,sub.name),clock])});children.push((0,react_jsx_runtime.jsx)('div',{className:'dspTree'},'tree',rows))}return (0,react_jsx_runtime.jsx)('div',{className:'dspExtras'},'extras',children)}catch(error){return null}}
`;

// jsx/jsxs 的签名是 (type, props, key)，children 必须放进 props；本文件统一用 dspH 映射成 createElement。
// 直接按 jsx 的三段式写法把 children 当第四个参数传，children 会被丢弃，界面上只剩空壳。
const jsxShim =
  'function dspH(type,props,key,children){const p=props===void 0?{}:props;if(key!==void 0&&p.key===void 0)p.key=key;return children===void 0?react.createElement(type,p):react.createElement(type,p,children)}';
const renderFixed = renderSource
  .replaceAll('(0,react_jsx_runtime.jsxs)', 'dspH')
  .replaceAll('(0,react_jsx_runtime.jsx)', 'dspH');

const helpers = `\n${jsxShim}\n${logicSource}\n${renderFixed}\n`;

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
  ['没有残留 export', !/^export /m.test(patched.slice(anchorAt, anchorAt + logicSource.length + 200))],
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
