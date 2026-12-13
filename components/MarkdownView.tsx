"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

interface MarkdownViewProps {
  content: string;
  variant?: "editorial" | "companion";
}

export function MarkdownView({
  content,
  variant = "editorial",
}: MarkdownViewProps) {
  return (
    <div className={variant === "editorial" ? "editorial-prose" : "companion-prose"}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}
