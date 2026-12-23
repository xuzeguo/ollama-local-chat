import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "./config.mjs";

const FILE = path.join(config.dataDir, "threads.json");

let db = { threads: {} };

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, "utf8"));
    db = parsed && typeof parsed === "object" && parsed.threads ? parsed : { threads: {} };
  } catch {
    db = { threads: {} };
  }
}
load();

function persist() {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), "utf8");
    fs.renameSync(tmp, FILE);
  } catch (error) {
    console.error("[store] 持久化失败:", error.message);
  }
}

export const newId = () => crypto.randomUUID();

function makeTitle(text = "") {
  const title = String(text).replace(/\s+/g, " ").trim();
  return title.length > 26 ? `${title.slice(0, 26)}…` : title || "新对话";
}

export function listThreads() {
  return Object.values(db.threads)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((t) => ({
      id: t.id,
      title: t.title,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      model: t.model,
      messageCount: t.messages.length,
      preview: t.messages.length ? t.messages[t.messages.length - 1].content.slice(0, 60) : "",
    }));
}

export function getThread(id) {
  return db.threads[id] || null;
}

export function createThread({ id = newId(), title = "新对话", model = config.defaultModel } = {}) {
  const now = Date.now();
  const thread = { id, title, model, createdAt: now, updatedAt: now, messages: [] };
  db.threads[id] = thread;
  persist();
  return thread;
}

export function ensureThread(id, model) {
  return db.threads[id] || createThread({ id, model });
}

export function appendMessage(threadId, message) {
  const thread = db.threads[threadId];
  if (!thread) return null;
  const msg = { id: newId(), createdAt: Date.now(), ...message };
  thread.messages.push(msg);
  thread.updatedAt = Date.now();
  if (message.role === "user" && (thread.title === "新对话" || !thread.title)) {
    thread.title = makeTitle(message.content);
  }
  if (message.role === "user" && message.model) thread.model = message.model;
  persist();
  return msg;
}

/** 流式结束后更新助手消息（补全 tools 状态、正文等） */
export function finalizeAssistantMessage(threadId, messageId, patch) {
  const thread = db.threads[threadId];
  if (!thread) return null;
  const msg = thread.messages.find((m) => m.id === messageId);
  if (!msg) return null;
  Object.assign(msg, patch, { updatedAt: Date.now() });
  thread.updatedAt = Date.now();
  persist();
  return msg;
}

export function renameThread(id, title) {
  const thread = db.threads[id];
  if (!thread) return null;
  thread.title = makeTitle(title);
  thread.updatedAt = Date.now();
  persist();
  return thread;
}

export function deleteThread(id) {
  if (!db.threads[id]) return false;
  delete db.threads[id];
  persist();
  return true;
}
