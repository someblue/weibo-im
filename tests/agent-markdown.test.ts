import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentMarkdown } from "@/components/agent/AgentMarkdown";

/**
 * Agent output is not authored by us, so the renderer has to stay safe with hostile text as well
 * as correct with ordinary text. These run the real component, not a stand-in pipeline.
 */
function render(content: string): string {
  return renderToStaticMarkup(createElement(AgentMarkdown, { content }));
}

describe("agent markdown rendering", () => {
  it("renders the constructs the transcript promises", () => {
    const html = render(
      [
        "## 标题",
        "",
        "**粗体** 与 `行内代码`。",
        "",
        "- 第一项",
        "- 第二项",
        "",
        "```bash",
        "weibo-im contacts",
        "```",
        "",
        "| 话题 | 条数 |",
        "| --- | --- |",
        "| 排期 | 12 |",
      ].join("\n")
    );
    expect(html).toContain("<h2");
    expect(html).toContain("<strong");
    expect(html).toContain("<code");
    expect(html).toContain("<li");
    expect(html).toContain("<pre");
    expect(html).toContain("<table");
    // The source markers must not survive as literal text.
    expect(html).not.toContain("**粗体**");
  });

  it("opens links in a new tab without handing over the opener", () => {
    const html = render("参考 [文档](https://example.com/docs)。");
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it("shows raw HTML as text rather than parsing it", () => {
    const html = render('<script>window.__xss = 1;</script>\n\n<img src="x" onerror="window.__xss = 2;">');
    // Nothing became an element or an attribute: the whole thing is escaped text.
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('onerror="window');
    // An agent quoting a tag is content the reader needs, so it stays visible, escaped.
    expect(html).toContain("&lt;script&gt;");
  });

  it("refuses a javascript: destination", () => {
    const html = render("[点这里](javascript:alert(1))");
    expect(html).not.toContain("javascript:alert");
  });

  it("leaves a half-written code fence readable while it streams", () => {
    const html = render("说明如下：\n\n```bash\nweibo-im contacts");
    expect(html).toContain("<pre");
    expect(html).toContain("weibo-im contacts");
  });
});
