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

  it("renders unsafe Markdown URLs as text", () => {
    for (const href of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java&#x73;cript:alert(1)", "file:///etc/passwd"]) {
      expect(reportHtml(`[x](${href})`)).not.toContain("<a ");
      expect(reportHtml(`![x](${href})`)).not.toContain("<img ");
    }
    expect(reportHtml("[mail](mailto:a@example.com) ![chart](data:image/png;base64,AA==)")).toContain('href="mailto:a@example.com"');
    expect(reportHtml("![chart](data:image/png;base64,AA==)")).toContain('src="data:image/png;base64,AA=="');
  });
});
