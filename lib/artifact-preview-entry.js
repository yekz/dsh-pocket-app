// 产物预览页的浏览器入口：把三个渲染库挂到 window，供自包含预览 HTML 使用。
// 由 tools/build-artifact-preview.mjs 打成单文件 lib/artifact-preview-vendor.js（入库产物）。
import MarkdownIt from 'markdown-it';
import hljs from 'highlight.js/lib/common';
import DOMPurify from 'dompurify';

window.__dshPreviewLibs = {
  markdownit: MarkdownIt,
  hljs,
  DOMPurify,
};
