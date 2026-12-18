import { parseHTML } from "linkedom";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function injectBaseTagIfNeeded(html: string, url?: string): string {
  if (!url) return html;
  const trimmedUrl = url.trim();
  if (!trimmedUrl) return html;

  const baseTag = `<base href="${escapeHtmlAttr(trimmedUrl)}">`;
  if (/<head\b[^>]*>/i.test(html)) {
    return /<base\b/i.test(html)
      ? html
      : html.replace(/<head\b[^>]*>/i, (m) => `${m}${baseTag}`);
  }
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b([^>]*)>/i, `<html$1><head>${baseTag}</head>`);
  }
  return `<!doctype html><html><head>${baseTag}</head><body>${html}</body></html>`;
}

/**
 * Parses an HTML string into a standard DOM `Document` using `linkedom`,
 * avoiding `jsdom` / `@exodus/bytes` CJS-vs-ESM crashes on serverless runtimes.
 */
export function parseHtmlDocument(html: string, url?: string): Document {
  const prepared = injectBaseTagIfNeeded(html, url);
  const { document } = parseHTML(prepared);
  return document as unknown as Document;
}
