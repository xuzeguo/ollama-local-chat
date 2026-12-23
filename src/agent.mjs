import { ChatOllama } from "@langchain/ollama";
import { StateGraph, MessagesAnnotation, MemorySaver, START, END } from "@langchain/langgraph";
import { ToolNode } from "@langchain/langgraph/prebuilt";
import { SystemMessage, HumanMessage, AIMessage } from "@langchain/core/messages";
import { config } from "./config.mjs";
import { tools } from "./tools.mjs";
import { parseTextToolCalls, createToolStreamFilter } from "./tool-call-parser.mjs";

const TOOL_NAMES = tools.map((t) => t.name);

/** LangGraph 内置内存 checkpointer：按 thread_id 保存每个会话的消息状态 */
export const checkpointer = new MemorySaver();
const toolNode = new ToolNode(tools);

/** 已把磁盘历史同步进 checkpointer 的会话 */
const hydratedThreads = new Set();
const agentCache = new Map();

function createModel(modelName) {
  return new ChatOllama({
    baseUrl: config.ollamaBaseUrl,
    model: modelName,
    temperature: config.temperature,
    numCtx: config.numCtx,
  });
}

/** 根据模型名 + 是否启用联网工具，构建（并缓存）LangGraph Agent */
export function getAgent(modelName = config.defaultModel, withTools = true) {
  const key = `${modelName}::${withTools ? "tools" : "plain"}`;
  if (agentCache.has(key)) return agentCache.get(key);

  const model = createModel(modelName);
  const runnable = withTools ? model.bindTools(tools) : model;

  const callModel = async (state) => {
    const messages = [new SystemMessage(config.systemPrompt), ...state.messages];
    const response = await runnable.invoke(messages);

    // 兼容：部分本地模型（如 qwen2.5-coder）不会发起原生 tool_calls，而是把调用意图写成文本 JSON。
    // 这里把它转换成标准的 AIMessage.tool_calls，交给后面的 ToolNode 执行。
    if (withTools && !response.tool_calls?.length) {
      const text = chunkText(response.content);
      const parsed = parseTextToolCalls(text, TOOL_NAMES);
      if (parsed) {
        const toolCalls = parsed.toolCalls.map((call, index) => ({
          name: call.name,
          args: call.args,
          id: `call_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 8)}`,
          type: "tool_call",
        }));
        const aiMessage = new AIMessage({
          content: parsed.preamble || "",
          tool_calls: toolCalls,
        });
        console.log(`  [解析] 文本工具调用 → ${toolCalls.map((c) => `${c.name}(${JSON.stringify(c.args)})`).join(", ")}`);
        return { messages: [aiMessage] };
      }
    }
    return { messages: [response] };
  };

  const workflow = new StateGraph(MessagesAnnotation)
    .addNode("agent", callModel)
    .addEdge(START, "agent");

  if (withTools) {
    workflow
      .addNode("tools", toolNode)
      .addConditionalEdges(
        "agent",
        (state) => {
          const last = state.messages[state.messages.length - 1];
          return last?.tool_calls?.length ? "tools" : END;
        },
        { tools: "tools", [END]: END },
      )
      .addEdge("tools", "agent");
  } else {
    workflow.addEdge("agent", END);
  }

  const graph = workflow.compile({ checkpointer });
  agentCache.set(key, graph);
  return graph;
}

/** 服务重启后，checkpointer 为空：把磁盘上的历史消息回填进图状态，保证多轮上下文连续 */
export async function hydrateThread(graph, threadId, history) {
  if (hydratedThreads.has(threadId) || !history?.length) {
    hydratedThreads.add(threadId);
    return;
  }
  const messages = [];
  for (const msg of history) {
    if (!msg.content) continue;
    messages.push(msg.role === "user" ? new HumanMessage(msg.content) : new AIMessage(msg.content));
  }
  if (messages.length) {
    await graph.updateState({ configurable: { thread_id: threadId } }, { messages });
  }
  hydratedThreads.add(threadId);
}

export function forgetThread(threadId) {
  hydratedThreads.delete(threadId);
  try {
    checkpointer.deleteThread?.(threadId);
  } catch {
    /* ignore */
  }
}

function chunkText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("");
  }
  return "";
}

/**
 * 运行 Agent 并以事件回调方式流式输出
 * @param {object} params
 * @param {string} params.threadId
 * @param {string} params.message
 * @param {string} params.model
 * @param {boolean} params.webSearch
 * @param {Array} params.history 本轮之前的 UI 消息
 * @param {AbortSignal} params.signal
 * @param {(event: object) => void} params.onEvent
 */
export async function streamChat({ threadId, message, model, webSearch = true, history = [], signal, onEvent }) {
  const graph = getAgent(model, webSearch);
  await hydrateThread(graph, threadId, history);

  const stream = graph.streamEvents(
    { messages: [{ role: "user", content: message }] },
    {
      version: "v2",
      configurable: { thread_id: threadId },
      recursionLimit: 25,
      signal,
    },
  );

  let fullText = "";
  // 过滤模型输出中的文本工具调用 JSON，避免流式展示给用户
  let filter = webSearch ? createToolStreamFilter(TOOL_NAMES) : null;

  const emitToken = (text) => {
    if (!text) return;
    fullText += text;
    onEvent({ type: "token", content: text });
  };

  for await (const ev of stream) {
    if (ev.event === "on_chat_model_start") {
      filter = webSearch ? createToolStreamFilter(TOOL_NAMES) : null;
      onEvent({ type: "status", status: "thinking" });
    } else if (ev.event === "on_chat_model_stream") {
      const text = chunkText(ev.data?.chunk?.content);
      if (text) emitToken(filter ? filter.push(text) : text);
    } else if (ev.event === "on_chat_model_end") {
      if (filter) {
        const rest = filter.finish();
        filter = null;
        emitToken(rest);
      }
    } else if (ev.event === "on_tool_start") {
      onEvent({
        type: "tool_start",
        id: ev.run_id,
        name: ev.name,
        input: ev.data?.input ?? {},
      });
    } else if (ev.event === "on_tool_end") {
      const output = ev.data?.output;
      let raw = typeof output === "string" ? output : output?.content ?? "";
      if (Array.isArray(raw)) raw = raw.map((p) => p?.text ?? "").join("");
      onEvent({ type: "tool_end", id: ev.run_id, name: ev.name, output: String(raw ?? "") });
    } else if (ev.event === "on_tool_error") {
      const err = ev.data?.error;
      onEvent({
        type: "tool_end",
        id: ev.run_id,
        name: ev.name,
        output: JSON.stringify({ ok: false, error: err?.message || String(err) }),
      });
    }
  }

  return { content: fullText };
}

/** 检查 Ollama 服务是否可用，并列出本地模型 */
export async function listOllamaModels() {
  try {
    const res = await fetch(`${config.ollamaBaseUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const models = (data.models || [])
      .map((m) => ({
        name: m.name,
        size: m.size,
        parameterSize: m.details?.parameter_size || "",
        quantization: m.details?.quantization_level || "",
        family: m.details?.family || "",
        capabilities: m.capabilities || [],
        modifiedAt: m.modified_at,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { reachable: true, models };
  } catch (error) {
    return { reachable: false, models: [], error: error.message };
  }
}
