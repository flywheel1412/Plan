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
  href: string;
  canonicalUrl: string;
  host: string;
  path: string;
  token: string;
  kind: FeishuDocKind;
}

export interface FeishuLinkMatch {
  start: number;
  end: number;
  /** Original URL, including its query string. */
  raw: string;
  doc: FeishuDocRef;
  /** How the URL is written in the source Markdown. */
  syntax: "bare" | "markdown" | "autolink";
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
const TRAILING_PUNCTUATION = /[.,;:!?)\]}>，。；：！？、）】》」』]+$/u;

function isFeishuHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return FEISHU_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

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

function codeProtectedRanges(markdown: string): Uint8Array {
  const blocked = new Uint8Array(markdown.length);
  const block = (start: number, end: number) => {
    if (end > start) blocked.fill(1, start, end);
  };

  for (const match of markdown.matchAll(
    /^ {0,3}(`{3,}|~{3,})[^\n]*(?:\n[\s\S]*?^ {0,3}\1[ \t]*(?=\n|$)|[\s\S]*$)/gm,
  )) {
    const start = match.index ?? 0;
    block(start, start + match[0].length);
  }

  for (let i = 0; i < markdown.length; i += 1) {
    if (markdown[i] !== "`" || blocked[i]) continue;
    let size = 1;
    while (markdown[i + size] === "`") size += 1;
    const marker = "`".repeat(size);
    const end = markdown.indexOf(marker, i + size);
    if (end >= 0 && !blocked.subarray(i, end + size).includes(1)) {
      block(i, end + size);
      i = end + size - 1;
    }
  }

  return blocked;
}

const INLINE_MARKDOWN_LINK =
  /(!?)\[([^\]\n]*)\]\(\s*<?(https?:\/\/[^\s)<>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
const FEISHU_AUTOLINK = /<(https?:\/\/[^\s<>]+)>/g;
const ASCII_URL = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;

/**
 * Find Feishu links in Markdown outside code spans, including:
 * - bare URLs;
 * - `<https://...>` autolinks (how the editor serializes a pasted URL);
 * - `[https://...](https://...)` links whose visible text is still the URL.
 * Links with custom visible text are left alone. Trailing punctuation stays
 * outside the matched URL.
 */
export function findFeishuLinks(markdown: string): FeishuLinkMatch[] {
  const codeMask = codeProtectedRanges(markdown);
  const occupied = new Uint8Array(markdown.length);
  const block = (start: number, end: number) => {
    if (end > start) occupied.fill(1, start, end);
  };
  const isFree = (mask: Uint8Array, start: number, end: number) => {
    for (let index = start; index < end; index += 1) {
      if (mask[index]) return false;
    }
    return true;
  };
  const links: FeishuLinkMatch[] = [];

  for (const match of markdown.matchAll(INLINE_MARKDOWN_LINK)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (codeMask[start]) continue;
    block(start, end);
    const [, imageMarker, label, destination] = match;
    if (imageMarker) continue;
    const destDoc = parseFeishuDocUrl(destination);
    if (!destDoc) continue;
    const cleanLabel = label.trim();
    if (!/^https?:\/\//i.test(cleanLabel)) continue;
    // The editor may keep text typed after a pasted URL inside the same link
    // label, e.g. [https://... 说明](https://...). Treat that as a URL label
    // too and replace the whole label with the resolved document title.
    const labelUrl = cleanLabel.split(/\s+/)[0].replace(TRAILING_PUNCTUATION, "");
    const labelDoc = parseFeishuDocUrl(labelUrl);
    if (!labelDoc || labelDoc.canonicalUrl !== destDoc.canonicalUrl) continue;
    links.push({ start, end, raw: destination, doc: destDoc, syntax: "markdown" });
  }

  for (const match of markdown.matchAll(FEISHU_AUTOLINK)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (codeMask[start]) continue;
    block(start, end);
    const doc = parseFeishuDocUrl(match[1]);
    if (doc) links.push({ start, end, raw: match[1], doc, syntax: "autolink" });
  }

  for (const match of markdown.matchAll(ASCII_URL)) {
    const start = match.index ?? 0;
    if (codeMask[start] || occupied[start]) continue;
    let candidate = match[0];
    let doc = parseFeishuDocUrl(candidate);
    while (candidate.length > 0) {
      const trimmed = candidate.replace(TRAILING_PUNCTUATION, "");
      if (trimmed !== candidate) {
        candidate = trimmed;
        doc = parseFeishuDocUrl(candidate);
        continue;
      }
      if (doc) break;
      candidate = candidate.slice(0, -1);
      doc = parseFeishuDocUrl(candidate);
    }
    if (!doc) continue;
    const end = start + candidate.length;
    if (!isFree(codeMask, start, end) || !isFree(occupied, start, end)) continue;
    links.push({ start, end, raw: candidate, doc, syntax: "bare" });
  }

  links.sort((a, b) => a.start - b.start);
  return links;
}

function escapeMarkdownLabel(value: string): string {
  return value.replace(/([\\[\]]|[*_`])/g, "\\$1");
}

function escapeMarkdownDestination(value: string): string {
  return value.replace(/[()\s]/g, (character) => encodeURIComponent(character));
}

export type FeishuTitleResolver = (doc: FeishuDocRef) => string | null | Promise<string | null>;

/**
 * Convert bare Feishu links in Markdown into `[document title](original URL)`.
 * The URL and every other character in the Markdown remain untouched. Links
 * whose title cannot be resolved are left exactly as they were.
 */
export async function linkifyFeishuMarkdown(
  markdown: string,
  resolveTitle: FeishuTitleResolver,
): Promise<{ markdown: string; converted: number; unresolved: FeishuLinkMatch[] }> {
  const links = findFeishuLinks(markdown);
  if (links.length === 0) return { markdown, converted: 0, unresolved: [] };

  const unique = new Map<string, FeishuDocRef>();
  for (const link of links) unique.set(link.doc.canonicalUrl, link.doc);
  const titleEntries = await Promise.all(
    Array.from(unique.values()).map(async (doc) => {
      try {
        return [doc.canonicalUrl, await resolveTitle(doc)] as const;
      } catch {
        return [doc.canonicalUrl, null] as const;
      }
    }),
  );
  const titles = new Map(titleEntries.filter(([, title]) => Boolean(title)) as Array<[string, string]>);

  let result = "";
  let cursor = 0;
  let converted = 0;
  const unresolved: FeishuLinkMatch[] = [];
  for (const link of links) {
    const title = titles.get(link.doc.canonicalUrl);
    if (!title) {
      unresolved.push(link);
      continue;
    }
    result += markdown.slice(cursor, link.start);
    result += `[${escapeMarkdownLabel(title)}](${escapeMarkdownDestination(link.raw)})`;
    cursor = link.end;
    converted += 1;
  }
  if (converted === 0) return { markdown, converted: 0, unresolved };
  result += markdown.slice(cursor);
  return { markdown: result, converted, unresolved };
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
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

export function cleanFeishuTitle(raw: string): string | null {
  let title = decodeEntities(raw).replace(/\s+/g, " ").trim();
  title = title.replace(
    /\s*[-–—|·]\s*(?:飞书云文档|飞书文档|Feishu Docs|Lark Docs|Feishu|Lark)\s*$/i,
    "",
  ).trim();
  if (!title || title.length > 200) return null;
  if (/^(?:docs|feishu docs|lark docs|飞书云文档|飞书文档|feishu|lark)$/i.test(title)) return null;
  if (/^https?:\/\//i.test(title)) return null;
  if (/^(?:login(?:\?|$)|sign in\b|log in\b)/i.test(title)) return null;
  if (/^(?:feishu|lark|飞书)(?:\s*[-–—|·]\s*)?(?:log\s*in|sign\s*in|login|登录)$/i.test(title)) return null;
  if (/^(?:feishu|lark)\s+accounts$/i.test(title)) return null;
  if (/accounts\.feishu\.cn|accounts\.larksuite\.com/i.test(title)) return null;
  if (/^(?:登录|飞书登录|lark login)(?:\s*[-–—|]\s*(?:feishu|lark|飞书))?$/i.test(title)) return null;
  return title;
}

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
      /* not a complete JSON event */
    }
  }
  return null;
}
