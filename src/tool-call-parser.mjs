/**
 * 兼容"把工具调用写成文本 JSON"的本地模型（如 qwen2.5-coder）。
 * 负责两件事：
 *  1. parseTextToolCalls：从模型文本输出中提取工具调用
 *  2. createToolStreamFilter：流式输出时把工具调用 JSON 扣住，不展示给用户
 */

function toCalls(value, toolNames) {
  const items = Array.isArray(value) ? value : [value];
  const calls = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    let name;
    let args;
    if (typeof item.name === "string") {
      name = item.name;
      args = item.arguments ?? item.args ?? item.parameters ?? item.input ?? {};
    } else if (item.function && typeof item.function === "object" && typeof item.function.name === "string") {
      name = item.function.name;
      args = item.function.arguments ?? item.arguments ?? {};
    } else if (typeof item.tool === "string") {
      name = item.tool;
      args = item.arguments ?? item.args ?? item.parameters ?? {};
    } else {
      continue;
    }
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        args = {};
      }
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) args = {};
    if (toolNames?.length && !toolNames.includes(name)) continue;
    calls.push({ name, args });
  }
  return calls;
}

/** 扫描文本中所有能 JSON.parse 成功的平衡对象/数组 */
function extractJsonObjects(source) {
  const out = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch !== "{" && ch !== "[") continue;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let j = i; j < source.length; j++) {
      const c = source[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end > i) {
      const text = source.slice(i, end + 1);
      try {
        const value = JSON.parse(text);
        out.push({ start: i, end: end + 1, text, value });
        i = end;
      } catch {
        /* 不是合法 JSON，继续 */
      }
    }
  }
  return out;
}

function parsePayload(raw, toolNames) {
  let value;
  try {
    value = JSON.parse(String(raw).trim());
  } catch {
    return [];
  }
  return toCalls(value, toolNames);
}

/**
 * 从模型文本中解析工具调用
 * @returns {{preamble: string, toolCalls: Array<{name:string,args:object}>}|null}
 */
export function parseTextToolCalls(text, toolNames = []) {
  if (!text || typeof text !== "string") return null;

  const spans = [];

  // 1) <tool_call>...</tool_call>
  const tagRe = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g;
  let m;
  while ((m = tagRe.exec(text))) {
    spans.push({ start: m.index, end: m.index + m[0].length, raw: m[1] });
  }

  // 2) ```json ... ``` 代码块
  if (!spans.length) {
    const fenceRe = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/g;
    while ((m = fenceRe.exec(text))) {
      const inner = m[1].trim();
      if (/^[[{]/.test(inner)) spans.push({ start: m.index, end: m.index + m[0].length, raw: inner });
    }
  }

  // 3) 裸 JSON 对象/数组
  if (!spans.length) {
    for (const obj of extractJsonObjects(text)) {
      spans.push({ start: obj.start, end: obj.end, raw: obj.text });
    }
  }

  const toolCalls = [];
  let preamble = "";
  for (const span of spans) {
    const calls = parsePayload(span.raw, toolNames);
    if (!calls.length) continue;
    if (!toolCalls.length) preamble = text.slice(0, span.start).trim();
    toolCalls.push(...calls);
  }
  if (!toolCalls.length) return null;
  return { preamble, toolCalls };
}

const KEY_NAMES = ["name", "tool", "tool_name", "function"];

/** 在缓冲区中寻找"可能是工具调用开头"的位置，找不到返回 -1 */
function holdStart(buf, toolNames) {
  // <tool_call> 标签
  const tagIdx = buf.lastIndexOf("<tool_call>");
  if (tagIdx >= 0) return tagIdx;
  const lt = buf.lastIndexOf("<");
  if (lt >= 0) {
    const tail = buf.slice(lt).trim();
    if (tail.length > 0 && tail.length < 11 && "<tool_call>".startsWith(tail)) return lt;
  }

  // 代码块包裹的工具调用：```json {"name": ...
  const fenced = /```(?:json|JSON)?\s*\n?\s*\{\s*"(?:name|tool|tool_name|function)"\s*:/.exec(buf);
  if (fenced) return fenced.index;

  // 裸 JSON 工具调用：{"name": ...
  const re = /\{\s*"(?:name|tool|tool_name|function)"\s*:/g;
  let m;
  while ((m = re.exec(buf))) {
    const slice = buf.slice(m.index);
    const nameM = /"(?:name|tool)"\s*:\s*"([^"]*)"/.exec(slice);
    if (nameM && toolNames.length && !toolNames.some((t) => t.startsWith(nameM[1]))) {
      continue; // 不是已知工具名，跳过继续找
    }
    return m.index;
  }

  // 末尾正在形成的候选（还没输出完整 key）
  const braceTail = /\{\s*"([a-zA-Z_]{0,12})"?\s*:?\s*$/.exec(buf);
  if (braceTail) {
    const key = braceTail[1] || "";
    if (key === "" || KEY_NAMES.some((k) => k.startsWith(key))) return braceTail.index;
  }
  const fenceTail = /```(?:json|JSON)?\s*\n?\s*\{?\s*"([a-zA-Z_]{0,12})"?\s*:?\s*$/.exec(buf);
  if (fenceTail) {
    const key = fenceTail[1] || "";
    if (key === "" || KEY_NAMES.some((k) => k.startsWith(key))) return fenceTail.index;
  }
  return -1;
}

/**
 * 流式过滤器：push 返回可以立即展示给用户的文本；finish 在模型本轮结束时调用，
 * 若挂起内容是合法工具调用则丢弃（由 Agent 节点接管执行），否则补发。
 */
export function createToolStreamFilter(toolNames = []) {
  let buffer = "";
  return {
    push(text) {
      if (!text) return "";
      buffer += text;
      const idx = holdStart(buffer, toolNames);
      if (idx === -1) {
        const out = buffer;
        buffer = "";
        return out;
      }
      if (idx === 0) return "";
      const out = buffer.slice(0, idx);
      buffer = buffer.slice(idx);
      return out;
    },
    finish() {
      if (!buffer) return "";
      const parsed = parseTextToolCalls(buffer, toolNames);
      const out = parsed ? "" : buffer;
      buffer = "";
      return out;
    },
  };
}
