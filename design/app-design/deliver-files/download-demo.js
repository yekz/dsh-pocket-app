// 设计稿演示：点击文件行/卡片后，下载图标变成完成勾。不做真实下载。
document.querySelectorAll('[data-download]').forEach(function (row) {
  row.addEventListener('click', function () {
    var btn = row.querySelector('.dl-btn');
    if (btn) btn.classList.add('is-done');
  });
});
var bulk = document.getElementById('bulk');
if (bulk) {
  bulk.addEventListener('click', function () {
    document.querySelectorAll('.dl-btn').forEach(function (b) { b.classList.add('is-done'); });
    bulk.textContent = '已开始下载';
  });
}
