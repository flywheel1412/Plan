export type FeishuDocKind =
  | "docx"
  | "docs"
  | "wiki"
  | "sheets"
  | "base"
  | "bitable"
  | "slides"
  | "mindnotes"
  | "minutes"
  | "file";

export interface FeishuDocRef {
  /** Original link to open when clicked. */
  href: string;
  /** Stable identity and link used for metadata lookup and caching. */
  canonicalUrl: string;
  host: string;
  path: string;
  token: string;
  kind: FeishuDocKind;
}

export interface FeishuTextPart {
  text: string;
  doc?: FeishuDocRef;
}

const DOC_KINDS: FeishuDocKind[] = [
  "docx",
  "docs",
  "wiki",
  "sheets",
  "base",
  "bitable",
  "slides",
  "mindnotes",
  "minutes",
  "file",
];

const FEISHU_DOMAINS = ["feishu.cn", "larksuite.com", "larkoffice.com"];
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?，。；：！？、）】》」』]+$/u;

function isFeishuHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return FEISHU_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Recognise common Feishu / Lark cloud-document links. Only recognised document
 * paths are returned, so unrelated pages (help centre, login, etc.) are ignored.
 */
export function parseFeishuDocUrl(raw: string): FeishuDocRef | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!isFeishuHost(url.hostname)) return null;

  const match = url.pathname.match(/^\/([a-z]+)\/([A-Za-z0-9_-]{6,})\/?$/);
  if (!match) return null;
  const kind = match[1].toLowerCase() as FeishuDocKind;
  if (!DOC_KINDS.includes(kind)) return null;

  const path = `/${kind}/${match[2]}`;
  const host = url.hostname.toLowerCase();
  return {
    href: url.href,
    canonicalUrl: `https://${host}${path}`,
    host,
    path,
    token: match[2],
    kind,
  };
}

/**
 * Split plain text into unchanged fragments and recognised Feishu document
 * links, keeping punctuation adjacent to the link outside of its boundary.
 */
export function splitFeishuText(text: string): FeishuTextPart[] | null {
  const parts: FeishuTextPart[] = [];
  let cursor = 0;
  let matched = false;
  URL_IN_TEXT.lastIndex = 0;

  for (let match = URL_IN_TEXT.exec(text); match; match = URL_IN_TEXT.exec(text)) {
    let candidate = match[0];
    let doc = parseFeishuDocUrl(candidate);
    while (!doc && candidate.length > 0) {
      const trimmed = candidate.replace(TRAILING_PUNCTUATION, "");
      candidate = trimmed.length < candidate.length ? trimmed : candidate.slice(0, -1);
      doc = parseFeishuDocUrl(candidate);
    }
    if (!doc) continue;
    const start = match.index;
    if (start > cursor) parts.push({ text: text.slice(cursor, start) });
    parts.push({ text: candidate, doc });
    matched = true;
    cursor = start + candidate.length;
    URL_IN_TEXT.lastIndex = cursor;
  }

  if (!matched) return null;
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts;
}

export function extractFeishuDocs(text: string): FeishuDocRef[] {
  const parts = splitFeishuText(text) ?? [];
  const seen = new Set<string>();
  const docs: FeishuDocRef[] = [];
  for (const part of parts) {
    if (!part.doc || seen.has(part.doc.canonicalUrl)) continue;
    seen.add(part.doc.canonicalUrl);
    docs.push(part.doc);
  }
  return docs;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  '#39': "'",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return NAMED_ENTITIES[name.toLowerCase()] ?? entity;
  });
}

function decodeJsonString(inner: string): string {
  try {
    return JSON.parse(`"${inner}"`) as string;
  } catch {
    return inner;
  }
}

/**
 * Feishu renders the document name in its server data even when <title> is
 * just the generic app name. Fall back to Open Graph and the title tag.
 */
export function parseFeishuHtmlTitle(html: string): string | null {
  const candidates: string[] = [];

  const serverTitle = html.match(/"meta"\s*:\s*\{\s*"title"\s*:\s*"((?:\\.|[^"\\])*)"/);
  if (serverTitle) candidates.push(decodeJsonString(serverTitle[1]));

  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    if (!/(?:property|name)\s*=\s*["'](?:og:title|twitter:title)["']/i.test(tag)) continue;
    const content = tag.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (content) candidates.push(decodeEntities(content[1] ?? content[2] ?? ""));
  }

  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleTag) candidates.push(decodeEntities(titleTag[1]));

  for (const candidate of candidates) {
    const title = cleanFeishuTitle(candidate);
    if (title) return title;
  }
  return null;
}

/** Normalise a title obtained from a page or reader response. */
export function cleanFeishuTitle(raw: string): string | null {
  let title = decodeEntities(raw)
    .replace(/\s+/g, " ")
    .trim();
  title = title.replace(
    /\s*[-–—|·]\s*(?:飞书云文档|飞书文档|Feishu Docs|Lark Docs|Feishu|Lark)\s*$/i,
    "",
  ).trim();
  if (!title || title.length > 200) return null;
  if (/^(?:docs|feishu docs|lark docs|飞书云文档|飞书文档|feishu|lark)$/i.test(title)) return null;
  if (/^https?:\/\//i.test(title)) return null;
  if (/^(?:login(?:\?|$)|sign in\b|log in\b)/i.test(title)) return null;
  if (/accounts\.feishu\.cn|accounts\.larksuite\.com/i.test(title)) return null;
  if (/^(?:登录|飞书登录|lark login)(?:\s*[-–—|]\s*(?:feishu|lark|飞书))?$/i.test(title)) return null;
  return title;
}

export function extractFeishuTitleFromReader(text: string): string | null {
  const plainTitle = text.match(/^(?:Title|标题)\s*:\s*(.+)$/im);
  if (plainTitle) return cleanFeishuTitle(plainTitle[1]);
  for (const line of text.split(/\r?\n/)) {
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
      /* ignore partial or non-JSON events and try the next line */
    }
  }
  return null;
}
