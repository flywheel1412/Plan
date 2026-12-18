import type { ComponentPropsWithoutRef, ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cx } from "../utils/ui";
import { parseFeishuDocUrl } from "../utils/feishu";
import { useFeishuTitle } from "../hooks/useFeishuTitle";

interface MarkdownViewProps {
  content: string;
  className?: string;
  compact?: boolean;
}

function plainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(plainText).join("");
  if (node && typeof node === "object" && "props" in node) {
    return plainText((node as { props: { children?: ReactNode } }).props.children);
  }
  return "";
}

function MarkdownLink({
  node,
  href,
  children,
  onClick,
  onPointerDown,
  className,
  ...props
}: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
  void node;
  const feishu = typeof href === "string" && parseFeishuDocUrl(href) !== null;
  const state = useFeishuTitle(feishu && typeof href === "string" ? href : null);
  const visibleText = plainText(children).trim();
  const isRawUrl = !visibleText || /^https?:\/\//i.test(visibleText);
  const display = feishu && state.title && isRawUrl ? state.title : children;

  return (
    <a
      {...props}
      href={href}
      className={cx(className, feishu && "feishu-doc-link")}
      title={feishu && state.title ? `${state.title} · 飞书云文档` : undefined}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        onClick?.(event);
        event.stopPropagation();
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        event.stopPropagation();
      }}
    >
      {display}
    </a>
  );
}

const components: Components = {
  a: (props) => <MarkdownLink {...props} />,
  img({ node, ...props }) {
    void node;
    return <img {...props} loading="lazy" alt={props.alt ?? ""} />;
  },
};

export function MarkdownView({ content, className, compact = false }: MarkdownViewProps) {
  if (!content.trim()) return null;
  return (
    <div className={cx("markdown-body", compact && "is-compact", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
