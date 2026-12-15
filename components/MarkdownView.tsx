"use client";

import React, { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Play } from "lucide-react";
import { parseTimestampToSeconds } from "@/lib/youtube";

interface MarkdownViewProps {
  content: string;
  variant?: "editorial" | "companion";
  onSeekTimestamp?: (seconds: number) => void;
}

const TIMESTAMP_SPLIT_RE = /(\[\d+:[0-5]\d(?::[0-5]\d)?\])/g;
const TIMESTAMP_EXACT_RE = /^\[\d+:[0-5]\d(?::[0-5]\d)?\]$/;

function renderTextWithSeekLinks(
  text: string,
  onSeekTimestamp: (seconds: number) => void
): React.ReactNode {
  const parts = text.split(TIMESTAMP_SPLIT_RE);
  if (parts.length === 1) return text;
  return parts.map((part, idx) => {
    if (TIMESTAMP_EXACT_RE.test(part)) {
      const sec = parseTimestampToSeconds(part);
      if (sec !== null) {
        return (
          <button
            key={`${part}-${idx}`}
            type="button"
            onClick={() => onSeekTimestamp(sec)}
            aria-label={`Seek video to ${part}`}
            className="mx-0.5 inline-flex items-center gap-1 rounded border border-[#9a3412]/25 bg-[#fff7ed] px-1.5 py-0.5 font-mono text-[0.78em] font-semibold text-[#9a3412] transition-colors hover:bg-[#ffedd5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9a3412]"
          >
            <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
            <span>{part}</span>
          </button>
        );
      }
    }
    return part;
  });
}

function mapChildrenWithSeek(
  children: React.ReactNode,
  onSeekTimestamp: (seconds: number) => void
): React.ReactNode {
  return React.Children.map(children, (child) => {
    if (typeof child === "string") {
      return renderTextWithSeekLinks(child, onSeekTimestamp);
    }
    if (
      React.isValidElement<{ children?: React.ReactNode }>(child) &&
      child.props.children !== undefined
    ) {
      return React.cloneElement(child, {
        children: mapChildrenWithSeek(child.props.children, onSeekTimestamp),
      });
    }
    return child;
  });
}

export function MarkdownView({
  content,
  variant = "editorial",
  onSeekTimestamp,
}: MarkdownViewProps) {
  const components = useMemo(() => {
    if (!onSeekTimestamp) return undefined;
    return {
      p: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => (
        <p {...props}>{mapChildrenWithSeek(children, onSeekTimestamp)}</p>
      ),
      li: ({ children, ...props }: React.LiHTMLAttributes<HTMLLIElement>) => (
        <li {...props}>{mapChildrenWithSeek(children, onSeekTimestamp)}</li>
      ),
      blockquote: ({
        children,
        ...props
      }: React.BlockquoteHTMLAttributes<HTMLQuoteElement>) => (
        <blockquote {...props}>
          {mapChildrenWithSeek(children, onSeekTimestamp)}
        </blockquote>
      ),
    };
  }, [onSeekTimestamp]);

  return (
    <div className={variant === "editorial" ? "editorial-prose" : "companion-prose"}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
