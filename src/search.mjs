import * as cheerio from "cheerio";
import { config } from "./config.mjs";

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

function cleanText(text = "") {
  return String(text).replace(/\s+/g, " ").trim();
}

function decodeBingUrl(href = "") {
  try {
    const url = new URL(href, "https://cn.bing.com");
    if (/(^|\.)bing\.com$/i.test(url.hostname) && url.pathname.startsWith("/ck/a")) {
      const u = url.searchParams.get("u");
      if (u && u.startsWith("a1")) {
        const b64 = u.slice(2).replace(/-/g, "+").replace(/_/g, "/");
        const decoded = Buffer.from(b64, "base64").toString("utf8");
        if (/^https?:\/\//i.test(decoded)) return decoded;
      }
    }
    return url.toString();
  } catch {
    return href;
  }
}

/** 必应中文站 HTML 搜索（无需 API Key） */
async function bingSearch(query, count) {
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&count=${count}&setlang=zh-Hans&ensearch=0`;
  const res = await fetch(url, {
    headers: BROWSER_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`Bing HTTP ${res.status}`);
  const $ = cheerio.load(await res.text());

  const results = [];
  const seen = new Set();
  $("li.b_algo").each((_, el) => {
    const anchor = $(el).find("h2 a").first();
    const title = cleanText(anchor.text());
    const link = decodeBingUrl(anchor.attr("href") || "");
    if (!title || !/^https?:\/\//i.test(link) || seen.has(link)) return;

    let snippet = "";
    for (const sel of [".b_caption p", ".b_algoSlug", ".b_lineclamp2", ".b_lineclamp3", ".b_lineclamp4", "p"]) {
      const node = $(el).find(sel).first();
      if (node.length && cleanText(node.text())) {
        snippet = cleanText(node.text());
        break;
      }
    }
    if (!snippet) {
      snippet = cleanText($(el).text().replace(title, "")).slice(0, 200);
    }
    seen.add(link);
    results.push({ title, url: link, snippet });
  });

  if (!results.length) throw new Error("Bing 未解析到结果（可能触发了验证码）");
  return results.slice(0, count);
}

/** DuckDuckGo HTML 版搜索（无需 API Key，部分网络环境不可用） */
async function duckDuckGoSearch(query, count) {
  const res = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: {
      ...BROWSER_HEADERS,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: `q=${encodeURIComponent(query)}&kl=cn-zh`,
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const $ = cheerio.load(await res.text());

  const results = [];
  $(".result").each((_, el) => {
    const anchor = $(el).find(".result__a").first();
    const title = cleanText(anchor.text());
    let link = anchor.attr("href") || "";
    try {
      const parsed = new URL(link, "https://duckduckgo.com");
      const uddg = parsed.searchParams.get("uddg");
      if (uddg) link = uddg;
    } catch {
      /* ignore */
    }
    const snippet = cleanText($(el).find(".result__snippet").first().text());
    if (title && /^https?:\/\//i.test(link)) results.push({ title, url: link, snippet });
  });

  if (!results.length) throw new Error("DuckDuckGo 未解析到结果");
  return results.slice(0, count);
}

/** Tavily 搜索（可选，需要 TAVILY_API_KEY） */
async function tavilySearch(query, count) {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${config.tavilyApiKey}`,
    },
    body: JSON.stringify({
      query,
      max_results: count,
      search_depth: "basic",
      include_answer: false,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = await res.json();
  const results = (data.results || []).map((item) => ({
    title: cleanText(item.title),
    url: item.url,
    snippet: cleanText(item.content).slice(0, 300),
  }));
  if (!results.length) throw new Error("Tavily 未返回结果");
  return results;
}

/**
 * 统一联网搜索入口：按配置选择或自动降级
 * @returns {Promise<{provider: string, query: string, results: Array<{title:string,url:string,snippet:string}>}>}
 */
export async function webSearch(query, { count = config.maxSearchResults, provider = config.searchProvider } = {}) {
  const order =
    provider === "auto"
      ? [...(config.tavilyApiKey ? ["tavily"] : []), "bing", "duckduckgo"]
      : [provider];

  const errors = [];
  for (const name of order) {
    try {
      let results;
      if (name === "tavily") {
        if (!config.tavilyApiKey) throw new Error("未配置 TAVILY_API_KEY");
        results = await tavilySearch(query, count);
      } else if (name === "bing") {
        results = await bingSearch(query, count);
      } else if (name === "duckduckgo") {
        results = await duckDuckGoSearch(query, count);
      } else {
        throw new Error(`未知的搜索提供方: ${name}`);
      }
      return { provider: name, query, results };
    } catch (error) {
      errors.push(`${name}: ${error.message}`);
    }
  }
  throw new Error(`所有搜索源均失败（${errors.join("；")}）`);
}

/** 抓取网页正文 */
export async function fetchPage(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("URL 格式不正确");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("只支持 http / https 链接");

  const res = await fetch(url, {
    headers: BROWSER_HEADERS,
    redirect: "follow",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`页面请求失败 HTTP ${res.status}`);

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const raw = await res.text();

  if (!contentType.includes("html")) {
    return {
      url: url.toString(),
      title: "",
      content: cleanText(raw).slice(0, config.maxFetchChars),
    };
  }

  const $ = cheerio.load(raw);
  const title = cleanText($("title").first().text() || $("h1").first().text());

  $("script, style, noscript, svg, iframe, canvas, nav, header, footer, aside, form, button, select, .ad, .ads, .comment").remove();

  const root = $("article").first().length
    ? $("article").first()
    : $("main").first().length
      ? $("main").first()
      : $("body");

  const parts = [];
  const seen = new Set();
  root.find("h1, h2, h3, h4, p, li, pre, blockquote, td").each((_, el) => {
    const tag = el.tagName?.toLowerCase();
    if (!tag) return;
    // 跳过嵌套在 li / blockquote / pre / td 内部的块，避免重复
    if ($(el).parents("li, blockquote, pre, td").length) return;
    const text = cleanText($(el).text());
    if (text.length < 2 || seen.has(text)) return;
    seen.add(text);
    if (tag === "h1" || tag === "h2") parts.push(`\n## ${text}`);
    else if (tag === "h3" || tag === "h4") parts.push(`\n### ${text}`);
    else if (tag === "li") parts.push(`- ${text}`);
    else parts.push(text);
  });

  let content = parts.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!content) content = cleanText(root.text());
  if (content.length > config.maxFetchChars) {
    content = `${content.slice(0, config.maxFetchChars)}\n...(内容过长已截断)`;
  }

  return { url: url.toString(), title, content };
}
