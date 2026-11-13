// 线路行三列文本的单一来源。
// lineRow（首次渲染）与 updateCard 的增量更新必须都用它——改前增量分支把
// `url · 结果` 整串写进 .line-tail、还把 class 清成 '' / 'bad' 丢掉 line-tail
// 样式，探测结果就看不见了（某次合并引入的回归）。
export function lineCells(r, busy) {
  const url = r.url ?? '';
  const note = r.note ?? '';
  return {
    urlText: url,
    urlTitle: [url, note].filter(Boolean).join(' · '),
    tailText: busy ? '探测中…' : r.ok ? `${r.ms} ms` : `不通${note ? ` · ${note}` : ''}`,
    tailTitle: note || '',
    tailClass: `line-tail${r.ok || busy ? '' : ' bad'}`,
  };
}
