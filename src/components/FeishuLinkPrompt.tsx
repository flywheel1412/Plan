import { useRef, useState, type KeyboardEvent } from "react";
import type { FeishuLinkMatch } from "../utils/feishu";

interface FeishuLinkPromptProps {
  links: FeishuLinkMatch[];
  onApply: (link: FeishuLinkMatch, title: string) => void;
}

function FeishuLinkPromptItem({
  link,
  onApply,
}: {
  link: FeishuLinkMatch;
  onApply: (link: FeishuLinkMatch, title: string) => void;
}) {
  const [title, setTitle] = useState("");
  const composing = useRef(false);

  const submit = () => {
    const clean = title.trim();
    if (!clean) return;
    onApply(link, clean);
    setTitle("");
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && (composing.current || event.nativeEvent.isComposing)) {
      event.preventDefault();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div className="feishu-link-prompt-item">
      <span className="feishu-link-prompt-url" title={link.raw}>
        {link.raw}
      </span>
      <input
        value={title}
        aria-label={`为 ${link.raw} 输入文档标题`}
        placeholder="输入文档标题，转为 Markdown 链接"
        maxLength={160}
        onChange={(event) => setTitle(event.target.value)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={onKeyDown}
      />
      <button type="button" onClick={submit} disabled={!title.trim()}>
        转为链接
      </button>
    </div>
  );
}

/**
 * Fallback for documents that require Feishu login: once the title is known,
 * the bare URL is rewritten in the Markdown to `[title](original URL)`.
 */
export function FeishuLinkPrompt({ links, onApply }: FeishuLinkPromptProps) {
  if (links.length === 0) return null;
  return (
    <div className="feishu-link-prompt" role="region" aria-label="未能自动解析的飞书链接">
      <p className="feishu-link-prompt-heading">
        有 {links.length} 个飞书链接未能读取标题（可能需要飞书登录权限）。输入文档标题，即可把原链接改写为 Markdown 链接。
      </p>
      {links.map((link) => (
        <FeishuLinkPromptItem key={link.raw} link={link} onApply={onApply} />
      ))}
    </div>
  );
}
