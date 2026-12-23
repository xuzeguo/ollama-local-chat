/* global marked, DOMPurify, hljs */
(() => {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  marked.use({ gfm: true, breaks: true });

  /* ------------------------------ 图标 ------------------------------ */
  const LOGO_SVG =
    '<svg viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"><path d="M14 40c7-17 14-17 18-7s11 9 18-9" /></svg>';
  const ICONS = {
    search:
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>',
    page: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></svg>',
    tool: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17v3h3l5.3-5.3a4 4 0 0 0 5.4-5.4l-2.3 2.3-2-2 2.3-2.3Z" /></svg>',
    chevron:
      '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6" /></svg>',
    copy: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>',
    edit: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" /></svg>',
    trash:
      '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>',
  };

  /* ------------------------------ DOM ------------------------------ */
  const els = {
    sidebar: $("#sidebar"),
    sidebarMask: $("#sidebarMask"),
    menuBtn: $("#menuBtn"),
    newChatBtn: $("#newChatBtn"),
    threadList: $("#threadList"),
    threadCount: $("#threadCount"),
    modelSelect: $("#modelSelect"),
    statusDot: $("#statusDot"),
    statusText: $("#statusText"),
    modelPill: $("#modelPill"),
    chatTitle: $("#chatTitle"),
    chatScroll: $("#chatScroll"),
    welcome: $("#welcome"),
    suggestions: $("#suggestions"),
    messages: $("#messages"),
    composer: $("#composer"),
    input: $("#input"),
    sendBtn: $("#sendBtn"),
    stopBtn: $("#stopBtn"),
    searchChip: $("#searchChip"),
    composerHint: $("#composerHint"),
    toast: $("#toast"),
  };

  /* ------------------------------ 状态 ------------------------------ */
  const state = {
    threads: [],
    currentThreadId: null,
    messages: [],
    title: "新对话",
    models: [],
    defaultModel: "",
    model: localStorage.getItem("lac.model") || "",
    webSearch: localStorage.getItem("lac.webSearch") !== "0",
    streaming: false,
    abort: null,
    runSeq: 0,
  };

  /* ------------------------------ 工具函数 ------------------------------ */
  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
    return data;
  }

  let toastTimer = null;
  function toast(text, type = "info") {
    els.toast.textContent = text;
    els.toast.className = `toast show${type === "error" ? " error" : ""}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (els.toast.className = "toast"), 2800);
  }

  function timeAgo(ts) {
    const diff = Date.now() - Number(ts || 0);
    if (diff < 60 * 1000) return "刚刚";
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
    const d = new Date(Number(ts));
    const now = new Date();
    if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`;
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  }

  function hostOf(url) {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url || "";
    }
  }

  /* ------------------------------ Markdown 渲染 ------------------------------ */
  function renderMarkdown(text) {
    let html;
    try {
      html = marked.parse(text || "");
    } catch {
      html = esc(text || "");
    }
    html = DOMPurify.sanitize(html, { ADD_ATTR: ["target", "rel"] });
    const tpl = document.createElement("div");
    tpl.innerHTML = html;

    tpl.querySelectorAll("a").forEach((a) => {
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    });

    tpl.querySelectorAll("pre").forEach((pre) => {
      const code = pre.querySelector("code");
      if (code && window.hljs) {
        try {
          hljs.highlightElement(code);
        } catch {
          /* 忽略高亮失败 */
        }
      }
      const wrap = document.createElement("div");
      wrap.className = "code-block";
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(pre);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-code";
      btn.textContent = "复制";
      wrap.appendChild(btn);
    });

    return tpl.innerHTML;
  }

  /* ------------------------------ 渲染：侧边栏 ------------------------------ */
  function renderSidebar() {
    els.threadCount.textContent = state.threads.length ? String(state.threads.length) : "";
    if (!state.threads.length) {
      els.threadList.innerHTML = '<div class="thread-empty">还没有对话记录<br>在下方输入框开始聊天吧</div>';
      return;
    }
    els.threadList.innerHTML = state.threads
      .map(
        (t) => `
        <div class="thread-item${t.id === state.currentThreadId ? " active" : ""}" data-id="${esc(t.id)}">
          <div class="thread-main">
            <div class="thread-title">${esc(t.title || "新对话")}</div>
            <div class="thread-meta">${timeAgo(t.updatedAt)} · ${t.messageCount} 条消息</div>
          </div>
          <div class="thread-actions">
            <button type="button" data-action="rename" title="重命名">${ICONS.edit}</button>
            <button type="button" class="danger" data-action="delete" title="删除">${ICONS.trash}</button>
          </div>
        </div>`,
      )
      .join("");
  }

  async function refreshThreads() {
    try {
      const data = await api("/api/threads");
      state.threads = data.threads || [];
      renderSidebar();
    } catch {
      /* 忽略列表刷新失败 */
    }
  }

  /* ------------------------------ 渲染：模型与状态 ------------------------------ */
  function renderModels() {
    const names = state.models.map((m) => m.name);
    if (!names.length) names.push(state.model || state.defaultModel || "未检测到模型");
    els.modelSelect.innerHTML = names
      .map((name) => `<option value="${esc(name)}"${name === state.model ? " selected" : ""}>${esc(name)}</option>`)
      .join("");
    els.modelPill.textContent = state.model;
    els.modelPill.title = `当前模型：${state.model}`;
  }

  function renderStatus(health) {
    if (health?.ollama?.reachable) {
      els.statusDot.className = "status-dot ok";
      els.statusText.textContent = `Ollama 已连接 · ${state.models.length} 个本地模型`;
    } else {
      els.statusDot.className = "status-dot err";
      els.statusText.textContent = "未连接 Ollama，请先运行 ollama serve";
    }
  }

  function updateTitle() {
    els.chatTitle.textContent = state.title || "新对话";
    document.title = state.title && state.title !== "新对话" ? `${state.title} · Local Agent` : "Local Agent · 本地 AI 助手";
  }

  function syncSearchChip() {
    els.searchChip.classList.toggle("active", state.webSearch);
    els.searchChip.setAttribute("aria-pressed", String(state.webSearch));
    els.searchChip.title = state.webSearch ? "联网搜索已开启（点击关闭）" : "联网搜索已关闭（点击开启）";
  }

  function setWebSearch(value) {
    state.webSearch = Boolean(value);
    localStorage.setItem("lac.webSearch", state.webSearch ? "1" : "0");
    syncSearchChip();
  }

  function setStreaming(on) {
    state.streaming = on;
    els.sendBtn.hidden = on;
    els.stopBtn.hidden = !on;
    els.composerHint.textContent = on ? "正在生成回复，可点击右侧按钮停止" : "";
    updateSendState();
  }

  function updateSendState() {
    els.sendBtn.disabled = state.streaming || !els.input.value.trim();
  }

  /* ------------------------------ 渲染：消息 ------------------------------ */
  function toolCardHTML(t) {
    const isSearch = t.name === "web_search";
    const isFetch = t.name === "fetch_url";
    const input = t.input || {};
    const query = isSearch ? input.query || "" : isFetch ? input.url || "" : JSON.stringify(input);
    const label = isSearch ? "联网搜索" : isFetch ? "读取网页" : t.name;
    const icon = isSearch ? ICONS.search : isFetch ? ICONS.page : ICONS.tool;
    const done = t.status === "done";
    const failed = done && t.ok === false;

    let stateHtml;
    if (!done) {
      stateHtml = `<span class="spinner"></span><span>${isSearch ? "搜索中…" : isFetch ? "读取中…" : "执行中…"}</span>`;
    } else if (failed) {
      stateHtml = '<span class="fail">执行失败</span>';
    } else if (isSearch) {
      stateHtml = `<span class="ok">✓</span><span>${(t.results || []).length} 条结果</span>`;
    } else if (isFetch) {
      stateHtml = `<span class="ok">✓</span><span>${t.length ? `${t.length} 字` : "已读取"}</span>`;
    } else {
      stateHtml = '<span class="ok">✓</span><span>完成</span>';
    }

    let body = "";
    if (!done) {
      body = `<div class="tool-note">正在${isSearch ? "搜索" : "读取"}：${esc(query)}</div>`;
    } else if (failed) {
      body = `<div class="tool-note error">${esc(t.error || "工具执行失败")}</div>`;
    } else if (isSearch) {
      const results = t.results || [];
      body = results.length
        ? results
            .map(
              (r, i) => `
              <a class="source" href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">
                <span class="source-index">${i + 1}</span>
                <span class="source-main">
                  <span class="source-title">${esc(r.title || r.url)}</span>
                  <span class="source-url">${esc(hostOf(r.url))}</span>
                  <span class="source-snippet">${esc(r.snippet || "")}</span>
                </span>
              </a>`,
            )
            .join("")
        : '<div class="tool-note">没有找到相关结果</div>';
    } else if (isFetch) {
      body = `<div class="tool-note"><a href="${esc(t.url || query)}" target="_blank" rel="noopener noreferrer">${esc(t.title || t.url || query)}</a><br>${esc(t.preview || "")}…</div>`;
    } else {
      body = `<div class="tool-note">${esc(t.raw || "已完成")}</div>`;
    }

    const cls = ["tool-card", failed ? "error" : done ? "done" : "running", t.collapsed ? "collapsed" : ""].join(" ");
    return `
      <div class="${cls}" data-tool-id="${esc(t.id)}">
        <div class="tool-head">
          <span class="tool-icon">${icon}</span>
          <span class="tool-name">${esc(label)}</span>
          <span class="tool-query">${esc(query)}</span>
          <span class="tool-state">${stateHtml}</span>
          <button type="button" class="tool-toggle" title="展开 / 收起" aria-label="展开或收起">${ICONS.chevron}</button>
        </div>
        <div class="tool-body">${body}</div>
      </div>`;
  }

  function patchAssistant(msg) {
    const el = msg._el;
    if (!el) return;
    const toolsEl = el.querySelector(".tools");
    const thinkingEl = el.querySelector(".thinking");
    const contentEl = el.querySelector(".md");
    const footerEl = el.querySelector(".msg-footer");
    const tag = el.querySelector(".model-tag");
    if (tag && msg.model) tag.textContent = msg.model;

    const tools = msg.tools || [];
    const hasRunningTool = tools.some((t) => t.status === "running");

    // 工具卡片
    if (tools.length) {
      toolsEl.innerHTML = tools.map(toolCardHTML).join("");
      toolsEl.style.display = "";
    } else {
      toolsEl.innerHTML = "";
      toolsEl.style.display = "none";
    }

    // 思考提示
    const showThinking = Boolean(msg.streaming) && !msg.content && msg.status === "thinking" && !hasRunningTool;
    thinkingEl.hidden = !showThinking;
    if (showThinking) {
      thinkingEl.querySelector(".thinking-text").textContent = tools.length ? "正在阅读搜索结果…" : "正在思考…";
    }

    // 正文
    if (msg.content) {
      contentEl.innerHTML = renderMarkdown(msg.content);
      if (msg.streaming) {
        const cursor = document.createElement("span");
        cursor.className = "typing-cursor";
        const last = contentEl.lastElementChild;
        if (last && ["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "BLOCKQUOTE"].includes(last.tagName)) {
          last.appendChild(cursor);
        } else if (last && (last.tagName === "UL" || last.tagName === "OL") && last.lastElementChild) {
          last.lastElementChild.appendChild(cursor);
        } else {
          contentEl.appendChild(cursor);
        }
      }
    } else if (msg.error) {
      contentEl.innerHTML = `<div class="tool-note error">⚠️ ${esc(msg.error)}</div>`;
    } else {
      contentEl.innerHTML = "";
    }

    // 底部状态与操作
    let footer = "";
    if (msg.stopped) footer += '<span class="stopped-tag">已停止生成</span>';
    if (msg.error) footer += '<span class="error-tag">生成出错</span>';
    if (!msg.streaming && msg.content) {
      footer += `<button type="button" class="msg-action" data-action="copy">${ICONS.copy} 复制</button>`;
      if (msg.elapsed) footer += `<span>${(msg.elapsed / 1000).toFixed(1)}s</span>`;
    }
    footerEl.innerHTML = footer;
  }

  function createMessageEl(msg) {
    if (msg.role === "user") {
      const el = document.createElement("div");
      el.className = "msg user";
      el.dataset.id = msg.id;
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      bubble.textContent = msg.content;
      el.appendChild(bubble);
      msg._el = el;
      return el;
    }

    const el = document.createElement("div");
    el.className = "msg assistant";
    el.dataset.id = msg.id;
    el.innerHTML = `
      <div class="avatar">${LOGO_SVG}</div>
      <div class="body">
        <div class="msg-meta">
          <span class="author">Local Agent</span>
          <span class="model-tag">${esc(msg.model || "")}</span>
        </div>
        <div class="tools" style="display:none"></div>
        <div class="thinking" hidden>
          <span class="dots"><i></i><i></i><i></i></span>
          <span class="thinking-text">正在思考…</span>
        </div>
        <div class="md"></div>
        <div class="msg-footer"></div>
      </div>`;
    msg._el = el;
    patchAssistant(msg);
    return el;
  }

  function renderMessages() {
    els.messages.innerHTML = "";
    const empty = state.messages.length === 0;
    els.welcome.classList.toggle("hidden", !empty);
    state.messages.forEach((msg) => els.messages.appendChild(createMessageEl(msg)));
    scrollToBottom(true);
  }

  function appendMessageEl(msg) {
    els.welcome.classList.toggle("hidden", state.messages.length > 0);
    els.messages.appendChild(createMessageEl(msg));
  }

  function scrollToBottom(force = false) {
    const box = els.chatScroll;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
    if (force || nearBottom) {
      box.scrollTo({ top: box.scrollHeight, behavior: force ? "smooth" : "auto" });
    }
  }

  /* ------------------------------ 会话操作 ------------------------------ */
  function stopStreaming() {
    if (state.abort) {
      try {
        state.abort.abort();
      } catch {
        /* ignore */
      }
    }
  }

  function closeSidebar() {
    els.sidebar.classList.remove("open");
    els.sidebarMask.classList.remove("show");
  }

  function newChat() {
    stopStreaming();
    state.runSeq += 1;
    state.streaming = false;
    state.abort = null;
    state.currentThreadId = null;
    state.messages = [];
    state.title = "新对话";
    localStorage.removeItem("lac.lastThread");
    setStreaming(false);
    updateTitle();
    renderMessages();
    renderSidebar();
    closeSidebar();
    els.input.focus();
  }

  async function openThread(id) {
    if (state.streaming) {
      stopStreaming();
      state.runSeq += 1;
      state.streaming = false;
      state.abort = null;
      setStreaming(false);
    }
    try {
      const { thread } = await api(`/api/threads/${id}`);
      state.currentThreadId = thread.id;
      state.title = thread.title || "新对话";
      state.messages = (thread.messages || []).map((m) => ({
        ...m,
        tools: (m.tools || []).map((t) => ({ ...t, collapsed: false })),
        streaming: false,
        status: "done",
      }));
      localStorage.setItem("lac.lastThread", thread.id);
      updateTitle();
      renderMessages();
      renderSidebar();
      closeSidebar();
    } catch (error) {
      toast(error.message || "加载会话失败", "error");
      await refreshThreads();
      newChat();
    }
  }

  async function deleteThread(id) {
    if (!window.confirm("确定删除这个对话吗？删除后无法恢复。")) return;
    try {
      await api(`/api/threads/${id}`, { method: "DELETE" });
      if (id === state.currentThreadId) newChat();
      await refreshThreads();
      toast("对话已删除");
    } catch (error) {
      toast(error.message || "删除失败", "error");
    }
  }

  async function renameThread(id, oldTitle) {
    const input = window.prompt("重命名对话", oldTitle || "");
    if (input === null) return;
    const title = input.trim();
    if (!title) return;
    try {
      const { thread } = await api(`/api/threads/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ title }),
      });
      if (id === state.currentThreadId) {
        state.title = thread.title;
        updateTitle();
      }
      await refreshThreads();
    } catch (error) {
      toast(error.message || "重命名失败", "error");
    }
  }

  /* ------------------------------ 发送与流式接收 ------------------------------ */
  function handleEvent(ev, msg, schedulePatch) {
    switch (ev.type) {
      case "thread": {
        state.currentThreadId = ev.threadId;
        localStorage.setItem("lac.lastThread", ev.threadId);
        if (ev.messageId) {
          msg.id = ev.messageId;
          if (msg._el) msg._el.dataset.id = msg.id;
        }
        if (ev.title) {
          state.title = ev.title;
          updateTitle();
        }
        refreshThreads();
        break;
      }
      case "status": {
        if (!msg.content) {
          msg.status = "thinking";
          schedulePatch();
        }
        break;
      }
      case "token": {
        msg.content += ev.content;
        msg.status = "answering";
        schedulePatch();
        scrollToBottom(false);
        break;
      }
      case "tool_start": {
        msg.tools.push({
          id: ev.id,
          name: ev.name,
          input: ev.input || {},
          status: "running",
          collapsed: false,
        });
        msg.status = "tool";
        patchAssistant(msg);
        scrollToBottom(false);
        break;
      }
      case "tool_end": {
        let tool = msg.tools.find((t) => t.id === ev.id);
        if (!tool) {
          tool = { id: ev.id, name: ev.name, input: {}, collapsed: false };
          msg.tools.push(tool);
        }
        tool.status = "done";
        tool.ok = ev.ok;
        tool.provider = ev.provider;
        tool.results = ev.results;
        tool.error = ev.error;
        tool.raw = ev.raw;
        tool.title = ev.title;
        tool.url = ev.url;
        tool.preview = ev.preview;
        tool.length = ev.length;
        patchAssistant(msg);
        scrollToBottom(false);
        break;
      }
      case "done": {
        msg.streaming = false;
        if (ev.title) {
          state.title = ev.title;
          updateTitle();
        }
        patchAssistant(msg);
        break;
      }
      case "error": {
        msg.error = ev.message || "生成失败";
        patchAssistant(msg);
        break;
      }
      default:
        break;
    }
  }

  async function sendMessage(rawText) {
    const text = String(rawText ?? "").trim();
    if (!text || state.streaming) return;
    if (!state.model) {
      toast("没有可用的本地模型，请先 ollama pull 一个模型", "error");
      return;
    }
    closeSidebar();

    const runId = ++state.runSeq;
    if (!state.currentThreadId) state.currentThreadId = crypto.randomUUID();
    els.welcome.classList.add("hidden");
    els.input.value = "";
    autoResize();

    const userMsg = { id: `local-${Date.now()}`, role: "user", content: text };
    state.messages.push(userMsg);
    appendMessageEl(userMsg);

    const assistant = {
      id: `pending-${Date.now()}`,
      role: "assistant",
      content: "",
      tools: [],
      model: state.model,
      webSearch: state.webSearch,
      streaming: true,
      status: "thinking",
      startedAt: performance.now(),
    };
    state.messages.push(assistant);
    appendMessageEl(assistant);
    scrollToBottom(true);

    setStreaming(true);
    const controller = new AbortController();
    state.abort = controller;

    let rafPending = false;
    const schedulePatch = () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        patchAssistant(assistant);
      });
    };

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId: state.currentThreadId,
          message: text,
          model: state.model,
          webSearch: state.webSearch,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `请求失败（HTTP ${res.status}）`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const line = frame.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          let ev;
          try {
            ev = JSON.parse(line.slice(6));
          } catch {
            continue;
          }
          handleEvent(ev, assistant, schedulePatch);
        }
      }
      assistant.streaming = false;
      assistant.elapsed = performance.now() - assistant.startedAt;
      patchAssistant(assistant);
    } catch (error) {
      assistant.streaming = false;
      assistant.elapsed = performance.now() - assistant.startedAt;
      if (error.name === "AbortError") {
        assistant.stopped = true;
      } else {
        assistant.error = error.message || "请求失败";
        toast(assistant.error, "error");
      }
      patchAssistant(assistant);
    } finally {
      if (state.runSeq === runId) {
        state.streaming = false;
        state.abort = null;
        setStreaming(false);
      }
      refreshThreads();
    }
  }

  /* ------------------------------ 输入框 ------------------------------ */
  function autoResize() {
    const ta = els.input;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`;
  }

  /* ------------------------------ 事件绑定 ------------------------------ */
  function bindEvents() {
    els.newChatBtn.addEventListener("click", newChat);
    els.menuBtn.addEventListener("click", () => {
      els.sidebar.classList.add("open");
      els.sidebarMask.classList.add("show");
    });
    els.sidebarMask.addEventListener("click", closeSidebar);

    els.threadList.addEventListener("click", (e) => {
      const item = e.target.closest(".thread-item");
      if (!item) return;
      const id = item.dataset.id;
      const actionBtn = e.target.closest("button[data-action]");
      if (actionBtn) {
        e.stopPropagation();
        const thread = state.threads.find((t) => t.id === id);
        if (actionBtn.dataset.action === "delete") deleteThread(id);
        else if (actionBtn.dataset.action === "rename") renameThread(id, thread?.title);
        return;
      }
      if (id !== state.currentThreadId) openThread(id);
      else closeSidebar();
    });

    els.modelSelect.addEventListener("change", () => {
      state.model = els.modelSelect.value;
      localStorage.setItem("lac.model", state.model);
      els.modelPill.textContent = state.model;
      els.modelPill.title = `当前模型：${state.model}`;
    });

    els.searchChip.addEventListener("click", () => setWebSearch(!state.webSearch));

    els.suggestions.addEventListener("click", (e) => {
      const card = e.target.closest(".suggestion");
      if (!card) return;
      if (card.dataset.search === "true") setWebSearch(true);
      else if (card.dataset.search === "false") setWebSearch(false);
      sendMessage(card.dataset.prompt || "");
    });

    els.input.addEventListener("input", () => {
      autoResize();
      updateSendState();
    });

    els.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (!state.streaming) sendMessage(els.input.value);
      }
    });

    els.composer.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!state.streaming) sendMessage(els.input.value);
    });

    els.stopBtn.addEventListener("click", stopStreaming);

    els.messages.addEventListener("click", async (e) => {
      const codeBtn = e.target.closest(".copy-code");
      if (codeBtn) {
        const code = codeBtn.closest(".code-block")?.querySelector("pre code");
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code.textContent || "");
          codeBtn.textContent = "已复制";
          codeBtn.classList.add("done");
          setTimeout(() => {
            codeBtn.textContent = "复制";
            codeBtn.classList.remove("done");
          }, 1500);
        } catch {
          toast("复制失败，请手动选择复制", "error");
        }
        return;
      }

      const toggle = e.target.closest(".tool-toggle");
      if (toggle) {
        const card = toggle.closest(".tool-card");
        const msgEl = card?.closest(".msg");
        const msg = state.messages.find((m) => m.id === msgEl?.dataset.id);
        const tool = msg?.tools?.find((t) => String(t.id) === card?.dataset.toolId);
        if (tool) {
          tool.collapsed = !tool.collapsed;
          card.classList.toggle("collapsed", tool.collapsed);
        }
        return;
      }

      const copyBtn = e.target.closest('[data-action="copy"]');
      if (copyBtn) {
        const msgEl = copyBtn.closest(".msg");
        const msg = state.messages.find((m) => m.id === msgEl?.dataset.id);
        if (!msg?.content) return;
        try {
          await navigator.clipboard.writeText(msg.content);
          copyBtn.innerHTML = `${ICONS.copy} 已复制`;
          setTimeout(() => {
            copyBtn.innerHTML = `${ICONS.copy} 复制`;
          }, 1500);
        } catch {
          toast("复制失败，请手动选择复制", "error");
        }
      }
    });
  }

  /* ------------------------------ 启动 ------------------------------ */
  async function init() {
    bindEvents();
    syncSearchChip();
    updateSendState();

    try {
      const health = await api("/api/health");
      state.defaultModel = health.defaultModel;
      state.models = health.ollama?.models || [];
      const names = state.models.map((m) => m.name);
      if (!state.model || !names.includes(state.model)) {
        state.model = names.includes(state.defaultModel) ? state.defaultModel : names[0] || health.defaultModel;
      }
      localStorage.setItem("lac.model", state.model);
      renderModels();
      renderStatus(health);
    } catch (error) {
      state.model = state.model || "未连接";
      renderModels();
      renderStatus(null);
      toast(`无法连接后端服务：${error.message}`, "error");
    }

    await refreshThreads();
    const last = localStorage.getItem("lac.lastThread");
    if (last && state.threads.some((t) => t.id === last)) {
      await openThread(last);
    } else {
      newChat();
    }
  }

  init();
})();
