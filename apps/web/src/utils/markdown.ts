import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({
  breaks: true,
  gfm: true,
});

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node instanceof Element && node.tagName === "A") {
    if (node.getAttribute("target") === "_blank") {
      const existing = node.getAttribute("rel") ?? "";
      const tokens = new Set(existing.split(/\s+/u).filter(Boolean));
      tokens.add("noopener");
      tokens.add("noreferrer");
      node.setAttribute("rel", Array.from(tokens).join(" "));
    }
  }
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
