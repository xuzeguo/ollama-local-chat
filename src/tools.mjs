import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { webSearch, fetchPage } from "./search.mjs";

export const webSearchTool = tool(
  async ({ query, maxResults }) => {
    try {
      const count = Math.min(Math.max(Number(maxResults) || 5, 1), 8);
      const data = await webSearch(query, { count });
      console.log(`  [工具] web_search("${query}") → ${data.provider} ${data.results.length} 条`);
      return JSON.stringify({ ok: true, ...data });
    } catch (error) {
      console.log(`  [工具] web_search("${query}") 失败: ${error.message}`);
      return JSON.stringify({ ok: false, error: error.message });
    }
  },
  {
    name: "web_search",
    description:
      "联网搜索实时信息。适用于新闻、时事、最新版本、价格、天气、人物近况、具体事实核查等需要最新资料的问题。返回 JSON：{ok, provider, query, results:[{title, url, snippet}]}。",
    schema: z.object({
      query: z.string().describe("搜索关键词，尽量精炼准确，例如：2026年 诺贝尔物理学奖"),
      maxResults: z.number().int().min(1).max(8).optional().describe("返回结果数量，默认 5"),
    }),
  },
);

export const fetchUrlTool = tool(
  async ({ url }) => {
    try {
      const page = await fetchPage(url);
      console.log(`  [工具] fetch_url("${url}") → ${page.content.length} 字`);
      return JSON.stringify({ ok: true, ...page });
    } catch (error) {
      console.log(`  [工具] fetch_url("${url}") 失败: ${error.message}`);
      return JSON.stringify({ ok: false, error: error.message });
    }
  },
  {
    name: "fetch_url",
    description:
      "抓取指定网页的标题和正文内容。当搜索结果摘要不足以回答问题时，用该工具读取最相关的 1-2 个链接。返回 JSON：{ok, url, title, content}。",
    schema: z.object({
      url: z.string().describe("要抓取的网页链接，必须是 http 或 https 开头的完整 URL"),
    }),
  },
);

export const tools = [webSearchTool, fetchUrlTool];
