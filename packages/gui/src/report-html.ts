import { mkdirSync } from "node:fs";
import path from "node:path";
import { Marked } from "marked";
import { chromium } from "playwright";

// The report is model output: raw HTML in it is shown as text, never run in the page.
const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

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
  mkdirSync(path.dirname(file), { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${PRINT_STYLE}</style></head><body>${html}</body></html>`);
    await page.pdf({ path: file, format: "A4", printBackground: true });
  } finally {
    await browser.close();
  }
}
