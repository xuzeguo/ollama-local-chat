import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || "127.0.0.1",
  ollamaBaseUrl: (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, ""),
  defaultModel: process.env.OLLAMA_MODEL || "qwen2.5-coder:7b",
  temperature: Number(process.env.OLLAMA_TEMPERATURE ?? 0.3),
  numCtx: Number(process.env.OLLAMA_NUM_CTX || 8192),
  // auto: 有 TAVILY_API_KEY 用 Tavily，否则 Bing -> DuckDuckGo
  searchProvider: (process.env.SEARCH_PROVIDER || "auto").toLowerCase(),
  tavilyApiKey: process.env.TAVILY_API_KEY || "",
  maxSearchResults: Number(process.env.MAX_SEARCH_RESULTS || 5),
  maxFetchChars: Number(process.env.MAX_FETCH_CHARS || 4000),
  dataDir: path.join(ROOT, "data"),
  systemPrompt:
    process.env.SYSTEM_PROMPT ||
    `你是一个运行在本地的中文 AI 助手，可以借助工具完成需要实时信息或网页内容的任务。

可用工具：
1. web_search：联网搜索，返回 JSON 格式的搜索结果（title / url / snippet）。
2. fetch_url：抓取指定网页正文，返回 JSON（title / url / content）。

工具调用方式：
- 需要调用工具时，优先直接发起工具调用；如果你的运行环境无法发起原生工具调用，则只输出一行 JSON（不要代码块、不要解释文字、不要输出其他内容）：
  {"name":"web_search","arguments":{"query":"搜索关键词"}}
  或 {"name":"fetch_url","arguments":{"url":"https://..."}}
- 输出这行 JSON 后立即停止，等待系统返回工具结果（JSON 格式），不要自己编造结果。
- 工具使用规则：
  - 当问题涉及最新资讯、实时数据、具体事实核查，或你不确定的知识时，先调用 web_search，再根据结果作答。
  - 如果搜索结果摘要不足以回答，挑 1-2 个最相关的链接调用 fetch_url 查看正文。
  - 同一轮问题最多搜索 2-3 次，不要重复搜索相同关键词。
  - 工具返回的是 JSON 数据，请提取关键信息，不要原样粘贴 JSON。

回答规则：
- 默认使用简体中文，回答准确、简洁、结构清晰，合理使用 Markdown（标题、列表、表格、代码块）。
- 使用了联网信息时，在相应结论后用 Markdown 链接标注来源，例如 [标题](url)；不要编造来源。
- 不要编造工具没有返回的信息；不确定时直接说明。
- 代码问题给出可运行、带注释的代码。`,
};
