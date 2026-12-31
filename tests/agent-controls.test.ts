import { readFileSync, readdirSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AgentIcon } from "@/components/ui/agent-icon";

it("ships a local brand SVG for every built-in ACP entry, even without the display name", () => {
  const source = readFileSync("src/server/acp/local-agents.ts", "utf8");
  const slugs = Array.from(source.matchAll(/slug: "([^"]+)"/g), match => match[1]);
  expect(slugs).toContain("deepseek-harness");
  for (const slug of slugs) {
    const id = ["claude", "codex"].includes(slug) ? slug : `custom-detected-${slug}`;
    const markup = renderToStaticMarkup(createElement(AgentIcon, { id, name: id }));
    const url = markup.match(/src="(\/agent-brands\/[a-z]+\.svg)"/)?.[1];
    expect(url, id).toBeDefined();
    const svg = readFileSync(`public${url}`, "utf8");
    expect(svg).toContain("<svg");
    expect(svg).toContain("<path");
    expect(svg).not.toMatch(/<script|<foreignObject|(?:href|src)="(?!#)/i);
  }
  const unknown = renderToStaticMarkup(createElement(AgentIcon, { id: "custom-test", name: "河湾" }));
  expect(unknown).toContain(">河<");
});

it("keeps the picker, backup dialogs and shared UI free of native selects", () => {
  for (const dir of ["agent", "backup", "ui"]) {
    const root = `src/components/${dir}`;
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".tsx")) continue;
      expect(readFileSync(`${root}/${file}`, "utf8"), file).not.toMatch(/<select\b/);
    }
  }
});
