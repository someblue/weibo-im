import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

function nativeControl(node: ts.Node) {
  if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return false;
  if (!ts.isIdentifier(node.tagName)) return false;
  if (node.tagName.text === "select") return true;
  if (node.tagName.text !== "input") return false;
  return node.attributes.properties.some((attr) => {
    if (!ts.isJsxAttribute(attr) || attr.name.getText().toLowerCase() !== "type" || !attr.initializer)
      return false;
    const value = ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : attr.initializer;
    return !!value && ts.isStringLiteralLike(value) && value.text.toLowerCase() === "date";
  });
}

it("uses the shared select and calendar controls everywhere in src", () => {
  const violations: string[] = [];
  for (const entry of readdirSync("src", { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[jt]sx?$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const contents = readFileSync(path, "utf8");
    if (!/<(?:select|input)\b/.test(contents)) continue;
    const file = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (nativeControl(node))
        violations.push(path + ":" + (file.getLineAndCharacterOfPosition(node.getStart()).line + 1));
      ts.forEachChild(node, visit);
    }
    visit(file);
  }
  expect(violations).toEqual([]);
});
