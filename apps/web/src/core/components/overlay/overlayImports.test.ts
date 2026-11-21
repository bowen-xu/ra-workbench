import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("keeps floating Ariakit primitives behind the shared overlay boundary", () => {
  const directory = dirname(fileURLToPath(import.meta.url));
  const sourceRoot = join(directory, "../../..");
  const floating = new Set(["Dialog", "Menu", "Popover", "SelectPopover", "Tooltip", "Portal"]);
  const violations: string[] = [];
  const importedFloating = (source: string): boolean => {
    for (const match of source.matchAll(/\bimport\s*\{([\s\S]*?)\}\s*from\s*["']@ariakit\/react["']/g)) {
      for (const binding of match[1]!.split(",")) {
        const name = binding.trim().split(/\s+as\s+/u).at(-1)?.trim();
        if (name !== undefined && floating.has(name)) return true;
      }
    }
    return false;
  };
  function visit(folder: string) {
    for (const entry of readdirSync(folder, {withFileTypes: true})) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) { if (file !== directory) visit(file); continue; }
      if (!/\.tsx?$/.test(file) || /\.test\./.test(file)) continue;
      if (importedFloating(readFileSync(file, "utf8"))) violations.push(relative(sourceRoot, file));
    }
  }
  visit(sourceRoot);
  expect(violations).toEqual([]);
});

it("keeps raw modal backdrops and non-native body portals out of features", () => {
  const directory = dirname(fileURLToPath(import.meta.url));
  const sourceRoot = join(directory, "../../..");
  const violations: string[] = [];
  function visitFolder(folder: string) {
    for (const entry of readdirSync(folder, {withFileTypes: true})) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) { if (file !== directory) visitFolder(file); continue; }
      if (!/\.tsx?$/.test(file) || /\.test\./.test(file)) continue;
      const source = readFileSync(file, "utf8");
      const line = (offset: number) => source.slice(0, offset).split("\n").length;
      const report = (offset: number, reason: string) => violations.push(`${relative(sourceRoot, file)}:${line(offset)} ${reason}`);
      for (const match of source.matchAll(/createPortal\s*\(\s*([\s\S]*?),\s*document\.body\s*\)/g)) {
        const content = match[1]!.replace(/^\s*\(+|\)+\s*$/gu, "");
        const opening = content.match(/^\s*<([a-z][\w.-]*)([^>]*)>/u);
        // Native showModal() owns the browser top layer. Other floating body
        // portals must declare ownership through the shared adapter.
        if (!opening || opening[1] !== "dialog" || /\bopen(?:\s*=|\s|>)/u.test(opening[2]!)) report(match.index!, "unowned body portal");
      }
      for (const match of source.matchAll(/<([a-z][\w.-]*)\b([^>]*)>/gu)) {
        const tag = match[1]!, attributes = match[2]!;
        if (tag !== "dialog" && /\baria-modal\s*=\s*["']true["']/u.test(attributes)) report(match.index!, "raw modal backdrop");
        if (tag === "Toaster") {
          const prefix = source.slice(0, match.index!);
          if (prefix.lastIndexOf("<OverlayHost") < prefix.lastIndexOf("</OverlayHost>")) report(match.index!, "third-party notification without OverlayHost");
        }
      }
    }
  }
  visitFolder(sourceRoot);
  expect(violations).toEqual([]);
});
