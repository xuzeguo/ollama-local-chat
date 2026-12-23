# Local Agent Chat

本地运行的 AI 聊天页面：**Ollama 本地模型 + LangChain + LangGraph**，支持流式输出、多轮记忆、会话持久化和联网搜索。项目中的工具定义（`tool()` / `bindTools`）、对话记忆、工具调用解析等写法参考了 LangChain 官方示例与本地练习案例。

## 功能特性

- **流式输出**：LangGraph `streamEvents` → 服务端 SSE → 前端逐 token 渲染 Markdown
- **联网搜索**：内置 `web_search`（Bing 中文站 HTML 解析，无需 API Key）和 `fetch_url`（抓取网页正文）；配置 `TAVILY_API_KEY` 后自动优先使用 Tavily；Bing 失败自动降级 DuckDuckGo
- **工具调用可视化**：搜索卡片实时展示"搜索中 → 结果来源列表"，可折叠，来源可点击
- **多轮记忆**：LangGraph `MemorySaver` checkpointer 按 `thread_id` 保存消息状态；服务重启后自动从 `data/threads.json` 回填历史
- **会话管理**：侧边栏会话列表、重命名、删除，刷新页面自动恢复上次会话
- **本地模型切换**：自动读取 Ollama `/api/tags` 模型列表
- **停止生成**：`AbortController` 中断流式请求，保留已输出内容
- **兼容不支持原生 tool calling 的模型**：如 `qwen2.5-coder` 会把工具调用写成文本 JSON，后端自动解析并接管执行，流式输出时不会把 JSON 露给用户
- **离线可用**：前端依赖（marked / DOMPurify / highlight.js）已打包进 `public/vendor.js`，不依赖 CDN

## 快速开始

前置条件：本机已安装 [Ollama](https://ollama.com/) 并拉取了支持中文的模型（默认 `qwen2.5-coder:7b`）。

```bash
# 1. 确认 Ollama 在运行、模型已就绪
ollama serve            # 如未作为后台服务运行
ollama list             # 例如 qwen2.5-coder:7b / qwen3:8b / llama3.1:8b

# 2. 安装依赖
npm install

# 3. 配置（可选，不改也能跑）
cp .env.example .env

# 4. 启动
npm start
# 打开 http://127.0.0.1:3000
```

> 更换模型：页面左下角下拉切换，或修改 `.env` 里的 `OLLAMA_MODEL`。
> 如果模型本身支持原生工具调用（如 qwen3、llama3.1），会直接走 LangChain 原生 `tool_calls` 路径；不支持时自动走文本 JSON 解析兜底。

## 配置项（.env）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 服务端口 |
| `HOST` | `127.0.0.1` | 监听地址（仅本机访问） |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434` | Ollama 地址 |
| `OLLAMA_MODEL` | `qwen2.5-coder:7b` | 默认模型 |
| `OLLAMA_TEMPERATURE` | `0.3` | 采样温度 |
| `OLLAMA_NUM_CTX` | `8192` | 上下文窗口 |
| `SEARCH_PROVIDER` | `auto` | `auto` / `bing` / `duckduckgo` / `tavily` |
| `TAVILY_API_KEY` | 空 | 填写后 `auto` 模式优先用 Tavily |
| `MAX_SEARCH_RESULTS` | `5` | 搜索结果条数上限 |
| `MAX_FETCH_CHARS` | `4000` | `fetch_url` 返回正文最大字符数 |
| `SYSTEM_PROMPT` | 内置 | 覆盖系统提示词 |

## 目录结构

```
├── public/                 前端静态页面（原生 HTML/CSS/JS）
│   ├── index.html
│   ├── style.css           深色主题样式
│   ├── app.js              SSE 解析、流式渲染、会话管理
│   ├── vendor.js           marked + DOMPurify + highlight.js 打包产物
│   └── hljs-dark.css       代码高亮样式
├── src/
│   ├── server.mjs          Express 服务：静态资源 + /api 接口 + SSE
│   ├── agent.mjs           LangGraph 图（agent ↔ tools）、checkpointer、streamEvents
│   ├── tools.mjs           web_search / fetch_url 工具定义（LangChain tool + zod）
│   ├── search.mjs          搜索与网页抓取实现（Bing / DuckDuckGo / Tavily）
│   ├── tool-call-parser.mjs 文本工具调用解析 + 流式过滤器
│   ├── store.mjs           会话 JSON 持久化
│   ├── config.mjs          环境变量与系统提示词
│   └── vendor-entry.js     前端依赖打包入口
└── data/threads.json       会话记录（运行时生成）
```

## 工作原理

### 1. LangGraph 图

```
START → agent ──(有 tool_calls)──→ tools ──→ agent
          │
          └──(无 tool_calls)──→ END
```

- `agent` 节点：`ChatOllama.bindTools(tools).invoke([SystemMessage, ...messages])`
- `tools` 节点：`ToolNode(tools)` 执行 `web_search` / `fetch_url`，结果以 `ToolMessage` 回传
- 条件边：最后一条 `AIMessage` 带 `tool_calls` 就走 `tools`，否则结束
- 编译时挂载 `MemorySaver`，`thread_id` 即会话 ID

### 2. 文本工具调用兼容层

实测本机 `qwen2.5-coder:7b` / `coder7b-cline:latest` 通过 Ollama 调用时不会返回原生 `tool_calls`，而是输出：

```json
{"name": "web_search", "arguments": {"query": "LangGraph"}}
```

`tool-call-parser.mjs` 做了两件事：

1. **节点内解析**：`agent` 节点的响应没有原生 `tool_calls` 时，从文本里提取工具调用（支持裸 JSON、```json 代码块、`<tool_call>` 标签、`name/arguments`、`tool/args`、`function` 等写法），转成标准 `AIMessage.tool_calls`，交给 `ToolNode` 执行
2. **流式过滤**：模型开始输出 `{"name": ...` 时，`createToolStreamFilter` 会把这段 JSON 扣住，不推给前端；若本轮结束确认是合法工具调用则丢弃，否则补发

### 3. 流式协议

`POST /api/chat` 返回 `text/event-stream`，每帧 `data: {json}\n\n`：

| type | 说明 |
| --- | --- |
| `thread` | 会话 ID、标题、用户/助手消息 ID |
| `status` | `thinking`：模型开始一轮思考 |
| `token` | 正文增量 |
| `tool_start` | 工具开始执行：`id`、`name`、`input` |
| `tool_end` | 工具结束：`ok`、`results`（搜索）或 `title/url/preview`（抓取）或 `error` |
| `done` | 生成完成 |
| `error` | 出错信息 |

### 4. 记忆与持久化

- 运行期：LangGraph `MemorySaver` 持有每个 `thread_id` 的消息状态
- 落盘：每轮对话结束写入 `data/threads.json`（供侧边栏和刷新恢复）
- 重启后：首次继续某个会话时，把磁盘历史通过 `graph.updateState` 回填进 checkpointer

## 接口一览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 服务、Ollama 连接状态、本地模型列表 |
| GET | `/api/models` | 本地模型列表 |
| GET | `/api/threads` | 会话摘要列表 |
| GET | `/api/threads/:id` | 会话详情（含消息与工具记录） |
| PATCH | `/api/threads/:id` | 重命名 `{ title }` |
| DELETE | `/api/threads/:id` | 删除会话 |
| POST | `/api/chat` | 流式对话 `{ threadId, message, model, webSearch }` |

## 常见问题

- **页面提示"未连接 Ollama"**：先执行 `ollama serve`，确认 `OLLAMA_BASE_URL` 可访问。
- **默认模型不存在**：`ollama pull qwen2.5-coder:7b`，或在页面左下角切换已安装模型。
- **搜索失败**：Bing 页面结构或风控变化时可能解析不到结果，可在 `.env` 配置 `TAVILY_API_KEY` 并设 `SEARCH_PROVIDER=tavily`。
- **想换前端依赖版本**：改完 `package.json` 后执行 `npm run build:vendor` 重新打包 `public/vendor.js`。

## License

[MIT](./LICENSE)
