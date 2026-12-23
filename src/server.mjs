import express from "express";
import path from "node:path";
import { config, ROOT } from "./config.mjs";
import { streamChat, listOllamaModels, forgetThread } from "./agent.mjs";
import {
  newId,
  listThreads,
  getThread,
  ensureThread,
  appendMessage,
  finalizeAssistantMessage,
  renameThread,
  deleteThread,
} from "./store.mjs";

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));

const PUBLIC_DIR = path.join(ROOT, "public");
app.use(express.static(PUBLIC_DIR, { extensions: ["html"] }));

/* ------------------------------ 基础信息 ------------------------------ */

app.get("/api/health", async (_req, res) => {
  const ollama = await listOllamaModels();
  res.json({
    ok: true,
    defaultModel: config.defaultModel,
    searchProvider: config.searchProvider,
    hasTavily: Boolean(config.tavilyApiKey),
    ollama,
  });
});

app.get("/api/models", async (_req, res) => {
  const ollama = await listOllamaModels();
  res.json({ defaultModel: config.defaultModel, ...ollama });
});

/* ------------------------------ 会话管理 ------------------------------ */

app.get("/api/threads", (_req, res) => {
  res.json({ threads: listThreads() });
});

app.get("/api/threads/:id", (req, res) => {
  const thread = getThread(req.params.id);
  if (!thread) return res.status(404).json({ error: "会话不存在" });
  res.json({ thread });
});

app.patch("/api/threads/:id", (req, res) => {
  const title = String(req.body?.title || "").trim();
  if (!title) return res.status(400).json({ error: "标题不能为空" });
  const thread = renameThread(req.params.id, title);
  if (!thread) return res.status(404).json({ error: "会话不存在" });
  res.json({ thread });
});

app.delete("/api/threads/:id", (req, res) => {
  const ok = deleteThread(req.params.id);
  forgetThread(req.params.id);
  res.json({ ok });
});

/* ------------------------------ 流式对话 ------------------------------ */

const activeThreads = new Set();

function parseToolOutput(raw) {
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /* 非 JSON 输出 */
  }
  if (parsed && typeof parsed === "object") {
    if (parsed.ok === false) {
      return { ok: false, error: parsed.error || "工具执行失败" };
    }
    if (Array.isArray(parsed.results)) {
      return {
        ok: true,
        provider: parsed.provider,
        results: parsed.results.map((r) => ({
          title: r.title || "",
          url: r.url || "",
          snippet: r.snippet || "",
        })),
      };
    }
    if (typeof parsed.content === "string") {
      return {
        ok: true,
        title: parsed.title || "",
        url: parsed.url || "",
        preview: parsed.content.slice(0, 400),
        length: parsed.content.length,
      };
    }
    return { ok: true, raw: raw.slice(0, 500) };
  }
  return { ok: true, raw: raw.slice(0, 500) };
}

app.post("/api/chat", async (req, res) => {
  const body = req.body || {};
  const text = String(body.message || "").trim();
  const model = String(body.model || config.defaultModel);
  const webSearch = body.webSearch !== false;
  const rawId = String(body.threadId || "");

  if (!text) return res.status(400).json({ error: "消息不能为空" });
  if (text.length > 8000) return res.status(400).json({ error: "消息过长（最多 8000 字）" });

  const threadId = /^[a-zA-Z0-9_-]{8,64}$/.test(rawId) ? rawId : newId();
  if (activeThreads.has(threadId)) {
    return res.status(409).json({ error: "该会话正在生成回复，请稍候或先停止当前生成" });
  }
  activeThreads.add(threadId);

  const thread = ensureThread(threadId, model);
  const history = thread.messages.map(({ role, content }) => ({ role, content }));

  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders?.();

  const finished = { value: false };
  const send = (data) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  const controller = new AbortController();
  res.on("close", () => {
    if (!finished.value) controller.abort();
  });

  const userMessage = appendMessage(threadId, { role: "user", content: text, model });
  const assistantMessage = appendMessage(threadId, {
    role: "assistant",
    content: "",
    tools: [],
    model,
    webSearch,
  });

  send({
    type: "thread",
    threadId,
    title: thread.title,
    userMessageId: userMessage.id,
    messageId: assistantMessage.id,
    model,
  });

  let content = "";
  const toolEntries = new Map();

  const finish = ({ stopped = false, error = null } = {}) => {
    if (finished.value) return;
    finished.value = true;
    activeThreads.delete(threadId);
    finalizeAssistantMessage(threadId, assistantMessage.id, {
      content,
      tools: [...toolEntries.values()],
      stopped,
      error,
      model,
      webSearch,
    });
  };

  try {
    await streamChat({
      threadId,
      message: text,
      model,
      webSearch,
      history,
      signal: controller.signal,
      onEvent: (ev) => {
        if (ev.type === "token") {
          content += ev.content;
          send({ type: "token", content: ev.content });
        } else if (ev.type === "status") {
          send(ev);
        } else if (ev.type === "tool_start") {
          const entry = {
            id: ev.id,
            name: ev.name,
            input: ev.input || {},
            status: "running",
          };
          toolEntries.set(ev.id, entry);
          send({ type: "tool_start", ...entry });
        } else if (ev.type === "tool_end") {
          const entry = toolEntries.get(ev.id) || { id: ev.id, name: ev.name, input: {} };
          const parsed = parseToolOutput(ev.output);
          Object.assign(entry, { status: "done", ...parsed });
          toolEntries.set(ev.id, entry);
          send({ type: "tool_end", id: ev.id, name: ev.name, ...parsed });
        }
      },
    });

    finish();
    send({ type: "done", threadId, messageId: assistantMessage.id, title: getThread(threadId)?.title, stopped: false });
    res.end();
  } catch (error) {
    const aborted = controller.signal.aborted || error?.name === "AbortError" || error?.code === "ABORT_ERR";
    if (aborted) {
      finish({ stopped: true });
      console.log(`  [中止] 会话 ${threadId.slice(0, 8)} 已停止生成（已输出 ${content.length} 字）`);
      if (!res.writableEnded) res.end();
      return;
    }
    const message = error?.message || String(error);
    console.error("  [错误] /api/chat:", message);
    // 把仍在运行的工具标记为失败
    for (const entry of toolEntries.values()) {
      if (entry.status === "running") {
        entry.status = "done";
        entry.ok = false;
        entry.error = "生成已中断";
      }
    }
    finish({ error: message });
    send({ type: "error", message });
    if (!res.writableEnded) res.end();
  }
});

/* ------------------------------ 启动 ------------------------------ */

app.use((req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "接口不存在" });
  res.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

const server = app.listen(config.port, config.host, async () => {
  const ollama = await listOllamaModels();
  console.log("");
  console.log("  ┌──────────────────────────────────────────────┐");
  console.log(`  │  Local Agent Chat  →  http://${config.host}:${config.port}      │`);
  console.log("  └──────────────────────────────────────────────┘");
  console.log(`  Ollama   : ${config.ollamaBaseUrl}  ${ollama.reachable ? "✓ 已连接" : "✗ 未连接"}`);
  console.log(`  默认模型 : ${config.defaultModel}`);
  if (ollama.reachable) {
    console.log(`  本地模型 : ${ollama.models.map((m) => m.name).join(", ") || "（无）"}`);
    if (!ollama.models.some((m) => m.name === config.defaultModel)) {
      console.log(`  ⚠️ 默认模型 ${config.defaultModel} 不在本地模型列表中，请在页面左上角切换或先 ollama pull`);
    }
  } else {
    console.log(`  ⚠️ 无法连接 Ollama：${ollama.error}。请先执行 ollama serve`);
  }
  console.log(`  联网搜索 : ${config.searchProvider}${config.tavilyApiKey ? "（已配置 Tavily）" : "（Bing → DuckDuckGo 自动降级）"}`);
  console.log("");
});

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`端口 ${config.port} 已被占用，请在 .env 中修改 PORT`);
  } else {
    console.error(error);
  }
  process.exit(1);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log("\n正在关闭服务...");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
