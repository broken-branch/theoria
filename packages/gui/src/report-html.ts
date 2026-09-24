import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { Marked } from "marked";
import { chromium } from "playwright";

// The report is model output: raw HTML in it is shown as text, never run in the page.
const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeAttribute = (text: string) => escapeHtml(text).replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function safeUrl(href: string, image: boolean): string | undefined {
  const decoded = href.replace(/&#(?:x([0-9a-f]+)|([0-9]+));?|&(colon|tab|newline|amp);/gi, (entity, hex: string | undefined, decimal: string | undefined, name: string | undefined) => {
    if (hex || decimal) {
      const code = Number.parseInt(hex ?? decimal ?? "", hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return ({ colon: ":", tab: "\t", newline: "\n", amp: "&" } as Record<string, string>)[name!.toLowerCase()] ?? entity;
  });
  try {
    const protocol = new URL(decoded).protocol;
    if (protocol === "http:" || protocol === "https:" || (!image && protocol === "mailto:") || (image && protocol === "data:" && /^data:image\/[a-z0-9.+-]+[;,]/i.test(decoded))) return decoded;
  } catch { /* relative or malformed URL */ }
  return undefined;
}

const marked = new Marked({
  renderer: {
    // The GUI already has one h1 and the report card its own h2, so the report's own levels start below.
    heading({ tokens, depth }) {
      const level = Math.min(depth + 1, 4);
      return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
    },
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens);
      const safe = safeUrl(href, false);
      return safe ? `<a href="${escapeAttribute(safe)}">${label}</a>` : label;
    },
    image({ href, text }) {
      const safe = safeUrl(href, true);
      return safe ? `<img src="${escapeAttribute(safe)}" alt="${escapeAttribute(text)}">` : escapeHtml(text);
    },
  },
});

export function reportHtml(markdown: string): string {
  return marked.parse(markdown) as string;
}

const PRINT_STYLE = `
@page { size: A4; margin: 20mm; }
body { font: 11pt/1.55 Georgia, "Times New Roman", serif; color: #1a1a1a; }
h2, h3, h4 { font-weight: 600; line-height: 1.25; margin: 1.6em 0 .5em; page-break-after: avoid; }
h2 { font-size: 20pt; margin-top: 0; }
h3 { font-size: 14pt; }
h4 { font-size: 12pt; }
p, ul, ol { margin: 0 0 .8em; }
li { margin-bottom: .25em; }
code { font: 9.5pt/1.4 ui-monospace, Menlo, monospace; background: #f0efe9; padding: 0 .25em; }
pre { padding: .8em; background: #f0efe9; white-space: pre-wrap; }
a { color: inherit; }
a[href^="http"]::after { content: " (" attr(href) ")"; font-size: 8.5pt; color: #555; word-break: break-all; }
`;

export async function writePdf(html: string, file: string): Promise<void> {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${PRINT_STYLE}</style></head><body>${html}</body></html>`);
    await page.pdf({ path: file, format: "A4", printBackground: true });
    chmodSync(file, 0o600);
  } finally {
    await browser.close();
  }
}
