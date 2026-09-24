import { describe, expect, it } from "vitest";
import { reportHtml } from "./report-html.ts";

describe("reportHtml", () => {
  it("renders inline markdown and shifts headings below the report card's own", () => {
    const html = reportHtml("# Report\n\nA **bold** claim with `code` and a [source](https://example.com).\n\n1. first\n2. second");
    expect(html).toContain("<h2>Report</h2>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain('<a href="https://example.com">source</a>');
    expect(html).toContain("<ol>");
  });

  it("shows HTML in the model's report as text", () => {
    expect(reportHtml("before <script>alert(1)</script> after")).not.toContain("<script>");
  });
});
