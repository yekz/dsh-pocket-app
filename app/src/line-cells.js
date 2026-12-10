// 线路行的文本单一来源：lineRow（首次渲染）与 updateCard（增量更新）都调它。
//
// 版式约定（2026-11-14 定稿）：一行三列「标签 / 地址 / 结果」。
// 结果列只说这条线此刻怎么样：通就写延迟（`16 ms`），不通就写「不通」；
// 不通的原因另起一行红字放在地址下面——原因很长（「网络不可达（多半不在同一个 Wi-Fi）」），
// 挤在同一行会把地址压没。内网、公网各一行，两条都显示，不再只显示当前生效那条。
// 历史教训：结果列曾经允许折行（PITFALLS §5.4 第二、三次），窄屏下「73 ms」掉到地址下面很难看，
// 所以结果列固定 `white-space: nowrap`、宽度由内容决定，地址自己省略。

import { t } from './i18n/generated.js';

export function lineCells(r, busy) {
  const url = r.url ?? '';
  const note = r.note ?? '';
  const ms = Number(r.ms) || 0;
  // 探测中不写结论：上一次的「不通」留着会误导，胶囊那边已经在转圈（pill.busy）
  const known = !busy && r.ok !== false;
  const broken = !busy && r.ok === false;
  const msText = busy ? '' : known ? (ms > 0 ? `${ms} ms` : t('通')) : t('不通');
  return {
    urlText: url,
    urlTitle: [url, broken ? `${t('不通')}${note ? ` · ${note}` : ''}` : ''].filter(Boolean).join(' · '),
    msText,
    msClass: `line-ms${broken ? ' bad' : ''}`,
    // 原因只留原因本身：「不通」已经在结果列说了，这里再重复一遍是废话
    noteText: broken ? note : '',
    noteClass: 'line-note',
  };
}
