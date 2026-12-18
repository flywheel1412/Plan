import {
  cleanFeishuTitle,
  extractFeishuTitleFromReader,
  parseFeishuHtmlTitle,
  type FeishuDocRef,
} from "./feishu";

const TITLE_CACHE_KEY = "plan-kanban.feishuTitles.v2";
const TITLE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;
const MAX_CONCURRENT = 3;
const DIRECT_TIMEOUT_MS = 4000;
const READER_TIMEOUT_MS = 14000;
const FAILURE_RETRY_MS = 30_000;

interface CachedTitle {
  title: string;
  fetchedAt: number;
  source: "public" | "manual";
}

type Cache = Record<string, CachedTitle>;

let cache: Cache | null = null;
const inFlight = new Map<string, Promise<string | null>>();
const failedAt = new Map<string, number>();
const queue: Array<() => void> = [];
let active = 0;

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
        (entry.source === "manual" || Date.now() - entry.fetchedAt <= TITLE_TTL_MS)
      ) {
        cache[key] = {
          title: entry.title,
          fetchedAt: entry.fetchedAt,
          source: entry.source === "manual" ? "manual" : "public",
        };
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
    /* ignore quota/private-mode errors; the in-memory cache still works */
  }
}

/** Cached titles are also used synchronously when converting Markdown. */
export function getCachedFeishuTitle(canonicalUrl: string): string | null {
  const existing = loadCache()[canonicalUrl];
  if (!existing) return null;
  if (existing.source === "public" && Date.now() - existing.fetchedAt > TITLE_TTL_MS) {
    delete loadCache()[canonicalUrl];
    persistCache();
    return null;
  }
  return existing.title;
}

/** Remember a title typed by the user for a document that is not public. */
export function rememberFeishuTitle(doc: FeishuDocRef, rawTitle: string): boolean {
  const title = cleanFeishuTitle(rawTitle);
  if (!title) return false;
  loadCache()[doc.canonicalUrl] = { title, fetchedAt: Date.now(), source: "manual" };
  persistCache();
  return true;
}

function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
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
  if (!(response.headers.get("content-type") ?? "").includes("text/html")) return null;
  return parseFeishuHtmlTitle(await response.text());
}

async function fetchReaderTitle(doc: FeishuDocRef, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(`https://r.jina.ai/http://${doc.host}${doc.path}`, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    redirect: "follow",
    signal,
    headers: { Accept: "text/event-stream" },
  });
  if (!response.ok) return null;

  if ((response.headers.get("content-type") ?? "").includes("text/event-stream") && response.body) {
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
            /* not a complete JSON event; wait for more data */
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

async function resolveRemoteTitle(doc: FeishuDocRef): Promise<string | null> {
  try {
    const direct = await withTimeout(DIRECT_TIMEOUT_MS, (signal) => fetchDirectTitle(doc, signal));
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

function schedule<T>(task: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const run = () => {
      active += 1;
      void task()
        .then(resolve, reject)
        .finally(() => {
          active -= 1;
          const next = queue.shift();
          if (next) next();
        });
    };
    if (active < MAX_CONCURRENT) run();
    else queue.push(run);
  });
}

/**
 * Resolve a document title without touching task data. Public titles are
 * cached in localStorage; private documents fall back to the manual prompt
 * in the editor because a static site cannot obtain the user's Feishu login.
 */
export function resolveFeishuTitle(doc: FeishuDocRef): Promise<string | null> {
  const cached = getCachedFeishuTitle(doc.canonicalUrl);
  if (cached) return Promise.resolve(cached);

  const existing = inFlight.get(doc.canonicalUrl);
  if (existing) return existing;
  const failed = failedAt.get(doc.canonicalUrl);
  if (failed && Date.now() - failed < FAILURE_RETRY_MS) return Promise.resolve(null);

  const request = schedule(() => resolveRemoteTitle(doc))
    .then((title) => {
      if (!title) {
        failedAt.set(doc.canonicalUrl, Date.now());
        return null;
      }
      loadCache()[doc.canonicalUrl] = { title, fetchedAt: Date.now(), source: "public" };
      persistCache();
      failedAt.delete(doc.canonicalUrl);
      return title;
    })
    .finally(() => {
      inFlight.delete(doc.canonicalUrl);
    });
  inFlight.set(doc.canonicalUrl, request);
  return request;
}
