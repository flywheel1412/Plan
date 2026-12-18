import type { MouseEvent, PointerEvent } from "react";
import type { FeishuDocRef } from "../utils/feishu";
import { splitFeishuText } from "../utils/feishu";
import { useFeishuTitle } from "../hooks/useFeishuTitle";
import { cx } from "../utils/ui";

interface FeishuTextProps {
  text: string;
  /** Set false inside buttons/links where an interactive anchor is not valid. */
  link?: boolean;
  className?: string;
}

export function FeishuDocLabel({
  doc,
  fallback,
  interactive = false,
  className,
}: {
  doc: FeishuDocRef;
  fallback: string;
  interactive?: boolean;
  className?: string;
}) {
  const state = useFeishuTitle(doc.canonicalUrl);
  const label = state.title ?? fallback;

  if (!interactive) {
    return (
      <span
        className={cx("feishu-doc-name", className)}
        data-title-status={state.status}
        title={state.title ?? "正在尝试解析飞书文档名称"}
      >
        {label}
      </span>
    );
  }

  const stopActivation = (event: MouseEvent | PointerEvent) => event.stopPropagation();
  return (
    <a
      className={cx("feishu-doc-link", className)}
      href={doc.href}
      target="_blank"
      rel="noopener noreferrer"
      title={state.title ? `${state.title} · 飞书云文档` : "正在尝试解析飞书文档名称，点击打开原链接"}
      onClick={stopActivation}
      onPointerDown={stopActivation}
    >
      {label}
    </a>
  );
}

/** Render plain text, turning recognised Feishu cloud-doc URLs into named links. */
export function FeishuText({ text, link = true, className }: FeishuTextProps) {
  const parts = splitFeishuText(text);
  if (!parts) return <>{text}</>;
  return (
    <>
      {parts.map((part, index) =>
        part.doc ? (
          <FeishuDocLabel
            key={`${index}-${part.doc.canonicalUrl}`}
            doc={part.doc}
            fallback={part.text}
            interactive={link}
            className={className}
          />
        ) : (
          <span key={`text-${index}`}>{part.text}</span>
        ),
      )}
    </>
  );
}
