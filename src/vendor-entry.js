// 前端第三方库统一打包入口（离线可用，不依赖 CDN）
import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

window.marked = marked;
window.DOMPurify = DOMPurify;
window.hljs = hljs;
