import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({
  breaks: true,
  gfm: true,
});

export function renderSafeMarkdown(markdown: string): string {
  if (!markdown) return "";
  const rawHtml = marked.parse(markdown, { async: false }) as string;
  return DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    ALLOWED_ATTR: ["href", "title", "target", "rel", "class"],
  });
}

export function isReportContent(markdown: string): boolean {
  if (!markdown) return false;
  return markdown.length >= 240 || /\n\|.+\|\n\|[-:\s|]+\|/u.test(markdown);
}
