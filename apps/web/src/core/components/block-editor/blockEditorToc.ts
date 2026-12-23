import type { NoteTocOutlineItem, NoteTocSectionContribution } from "@research-assistant/workbench-sdk/domain-capabilities";
import type { BlockTreeNode } from "./blockSelectionRoots";
import { documentBodyBlocks, isDocumentTitle } from "./documentTitlePolicy";

export interface BlockEditorTocOptions {
  readonly enabled?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly title?: string | undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function extractInlineText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((raw) => {
    if (typeof raw === "string") return raw;
    const item = asRecord(raw);
    const props = asRecord(item.props);
    if (item.type === "text") return typeof item.text === "string" ? item.text : "";
    if (item.type === "link") return extractInlineText(item.content);
    if (item.type === "inlineFormula") return typeof props.source === "string" ? props.source : "";
    if (item.type === "researchMention") {
      if (Array.isArray(item.content)) {
        const inner = extractInlineText(item.content);
        if (inner) return inner;
      }
      return typeof props.labelSnapshot === "string" ? props.labelSnapshot : "";
    }
    if (item.type === "inlineExtension") {
      const fallback = typeof props.fallbackText === "string" ? props.fallbackText : "";
      const label = typeof props.extensionLabel === "string" ? props.extensionLabel : "";
      return fallback || label;
    }
    return typeof item.text === "string" ? item.text : "";
  }).join("");
}

function normalizeHeadingLevel(raw: unknown): 1 | 2 | 3 | 4 {
  const num = typeof raw === "number" ? Math.trunc(raw) : Number(raw);
  if (num === 1 || num === 2 || num === 3 || num === 4) return num;
  if (Number.isFinite(num) && num > 4) return 4;
  return 1;
}

/** Extracts the heading outline (H1-H4) in pre-order from a BlockNote document,
 * ignoring `documentTitle` and computing relative 0-based depth against the
 * minimum heading level present in the note. */
export function extractBlockEditorToc(blocks: readonly BlockTreeNode[]): readonly NoteTocOutlineItem[] {
  const rawHeadings: { readonly id: string; readonly level: 1 | 2 | 3 | 4; readonly text: string }[] = [];
  const visit = (nodes: readonly BlockTreeNode[]): void => {
    for (const node of nodes) {
      if (isDocumentTitle(node)) continue;
      const record = node as unknown as Record<string, unknown>;
      if (record.type === "heading") {
        const props = asRecord(record.props);
        const level = normalizeHeadingLevel(props.level);
        const text = extractInlineText(record.content).replace(/\s+/gu, " ").trim();
        rawHeadings.push({ id: node.id, level, text });
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(documentBodyBlocks(blocks));
  if (rawHeadings.length === 0) return [];
  const minLevel = Math.min(...rawHeadings.map(item => item.level));
  return rawHeadings.map(item => ({
    id: item.id,
    level: item.level,
    text: item.text,
    depth: Math.max(0, item.level - minLevel),
  }));
}

export function sameTocOutline(
  left: readonly NoteTocOutlineItem[],
  right: readonly NoteTocOutlineItem[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left[i]!;
    const b = right[i]!;
    if (a.id !== b.id || a.level !== b.level || a.text !== b.text || a.depth !== b.depth) {
      return false;
    }
  }
  return true;
}

/** Finds the heading block containing or immediately preceding `cursorBlockId`
 * in document pre-order. */
export function findSelectionHeadingId(
  blocks: readonly BlockTreeNode[],
  cursorBlockId: string | undefined,
): string | undefined {
  if (!cursorBlockId) return undefined;
  let lastHeadingId: string | undefined;
  let found: string | undefined;
  const visit = (nodes: readonly BlockTreeNode[]): boolean => {
    for (const node of nodes) {
      if (isDocumentTitle(node)) continue;
      const record = node as unknown as Record<string, unknown>;
      if (record.type === "heading") lastHeadingId = node.id;
      if (node.id === cursorBlockId) {
        found = lastHeadingId;
        return true;
      }
      if (Array.isArray(node.children) && node.children.length > 0 && visit(node.children)) {
        return true;
      }
    }
    return false;
  };
  visit(documentBodyBlocks(blocks));
  return found;
}

export function partitionTocSections(sections: readonly NoteTocSectionContribution[]): {
  readonly top: readonly NoteTocSectionContribution[];
  readonly bottom: readonly NoteTocSectionContribution[];
} {
  const priorityOf = (section: NoteTocSectionContribution): number =>
    typeof section.priority === "number" && Number.isFinite(section.priority) ? section.priority : 0;
  const sort = (list: NoteTocSectionContribution[]) =>
    list.sort((left, right) => priorityOf(right) - priorityOf(left));
  const top: NoteTocSectionContribution[] = [];
  const bottom: NoteTocSectionContribution[] = [];
  for (const section of sections) {
    if (section.placement === "top") top.push(section);
    else bottom.push(section);
  }
  return { top: sort(top), bottom: sort(bottom) };
}
