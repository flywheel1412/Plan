import { useEffect, useState } from "react";
import {
  parseFeishuDocUrl,
  extractFeishuTitleFromReader,
  cleanFeishuTitle,
  parseFeishuHtmlTitle,
  type FeishuDocRef,
} from "../utils/feishu";

export interface FeishuTitleState {
  title: string | null;
  status: "idle" | "loading" | "ready" | "error";
}

const TITLE_CACHE_KEY = "plan-kanban.feishuTitles.v1";
const TITLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const MAX_CONCURRENT = 2;
const DIRECT_TIMEOUT_MS = 4000;
const READER_TIMEOUT_MS = 14000;

interface CachedTitle {
  title: string;
  fetchedAt: number;
}

type Cache = Record<string, CachedTitle>;

let cache: Cache | null = null;
const states = new Map<string, FeishuTitleState>();
const subscribers = new Set<() => void>();
const pending: FeishuDocRef[] = [];
let active = 0;

const IDLE_STATE: FeishuTitleState = { title: null, status: "idle" };

function loadCache(): Cache {
  if (cache) return cache;
  cache = {};
  try {
    if (typeof localStorage === "undefined") return cache;
    const raw = localStorage.getItem(TITLE_CACHE_KEY);
    if (!raw) return cache;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return cache;
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const entry = value as Partial<CachedTitle> | null;
      if (
        entry &&
        typeof entry.title === "string" &&
        entry.title.trim() &&
        typeof entry.fetchedAt === "number" &&
        Date.now() - entry.fetchedAt <= TITLE_TTL_MS
      ) {
        cache[key] = { title: entry.title, fetchedAt: entry.fetchedAt };
      }
    }
  } catch {
    /* localStorage can be unavailable or contain stale data */
  }
  return cache;
}

function persistCache() {
  if (!cache || typeof localStorage === "undefined") return;
  try {
    const entries = Object.entries(cache)
      .sort(([, a], [, b]) => b.fetchedAt - a.fetchedAt)
      .slice(0, MAX_CACHE_ENTRIES);
    localStorage.setItem(TITLE_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* ignore quota/private-mode errors; in-memory cache still works */
  }
}

function notify() {
  subscribers.forEach((listener) => listener());
}

function setState(key: string, state: FeishuTitleState) {
  states.set(key, state);
  notify();
}

function getTitleState(key: string): FeishuTitleState {
  const current = states.get(key);
  if (current) return current;
  const cached = loadCache()[key];
  if (cached) {
    const ready: FeishuTitleState = { title: cached.title, status: "ready" };
    states.set(key, ready);
    return ready;
  }
  return IDLE_STATE;
}

function withTimeout<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return run(controller.signal).finally(() => clearTimeout(timer));
}

async function fetchDirectTitle(doc: FeishuDocRef, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(doc.canonicalUrl, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    redirect: "follow",
    signal,
    headers: { Accept: "text/html" },
  });
  if (!response.ok) return null;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) return null;
  return parseFeishuHtmlTitle(await response.text());
}

/**
 * Feishu document HTML is server rendered but does not allow cross-origin
 * reads. Jina Reader mirrors the public page with CORS, so use its SSE stream
 * and stop as soon as the first event carries the title.
 */
async function fetchReaderTitle(doc: FeishuDocRef, signal: AbortSignal): Promise<string | null> {
  const readerUrl = `https://r.jina.ai/http://${doc.host}${doc.path}`;
  const response = await fetch(readerUrl, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    redirect: "follow",
    signal,
    headers: { Accept: "text/event-stream" },
  });
  if (!response.ok) return null;
  const contentType = response.headers.get("content-type") ?? "";

  if (contentType.includes("text/event-stream") && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          try {
            const parsed = JSON.parse(data) as { title?: unknown };
            if (typeof parsed.title === "string") {
              const title = cleanFeishuTitle(parsed.title);
              if (title) return title;
            }
          } catch {
            /* not a complete JSON event; wait for more stream data */
          }
        }
      }
      return extractFeishuTitleFromReader(buffer);
    } finally {
      void reader.cancel().catch(() => undefined);
    }
  }

  return extractFeishuTitleFromReader(await response.text());
}

async function resolveTitle(doc: FeishuDocRef): Promise<string | null> {
  try {
    const direct = await withTimeout(DIRECT_TIMEOUT_MS, (signal) =>
      fetchDirectTitle(doc, signal),
    );
    if (direct) return direct;
  } catch {
    /* most cross-origin reads of Feishu pages are blocked by CORS */
  }
  try {
    return await withTimeout(READER_TIMEOUT_MS, (signal) => fetchReaderTitle(doc, signal));
  } catch {
    return null;
  }
}

function pump() {
  while (active < MAX_CONCURRENT && pending.length > 0) {
    const doc = pending.shift();
    if (!doc) break;
    active += 1;
    void resolveTitle(doc)
      .then((title) => {
        if (title) {
          const c = loadCache();
          c[doc.canonicalUrl] = { title, fetchedAt: Date.now() };
          persistCache();
          setState(doc.canonicalUrl, { title, status: "ready" });
        } else {
          setState(doc.canonicalUrl, { title: null, status: "error" });
        }
      })
      .finally(() => {
        active -= 1;
        pump();
      });
  }
}

export function requestFeishuTitle(url: string) {
  const doc = parseFeishuDocUrl(url);
  if (!doc) return;
  const key = doc.canonicalUrl;
  const current = getTitleState(key);
  if (current.status !== "idle") return;
  setState(key, { title: null, status: "loading" });
  if (!pending.some((item) => item.canonicalUrl === key)) pending.push(doc);
  pump();
}

/** Resolve a document title once per canonical link and share it across views. */
export function useFeishuTitle(href: string | null | undefined): FeishuTitleState {
  const doc = href ? parseFeishuDocUrl(href) : null;
  const key = doc?.canonicalUrl ?? "";
  const [state, setState] = useState<FeishuTitleState>(() =>
    key ? getTitleState(key) : IDLE_STATE,
  );

  useEffect(() => {
    if (!doc) {
      setState(IDLE_STATE);
      return;
    }
    const currentKey = doc.canonicalUrl;
    const sync = () => setState(getTitleState(currentKey));
    subscribers.add(sync);
    sync();
    requestFeishuTitle(currentKey);
    return () => {
      subscribers.delete(sync);
    };
  }, [key]);

  return state;
}
