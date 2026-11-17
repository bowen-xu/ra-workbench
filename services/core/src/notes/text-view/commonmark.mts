/** Finite pulldown event/UTF-8-offset contract over mature CommonMark/GFM parsers. */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmTable } from 'micromark-extension-gfm-table';
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table';
import { gfmTaskListItem } from 'micromark-extension-gfm-task-list-item';
import { gfmTaskListItemFromMarkdown } from 'mdast-util-gfm-task-list-item';
import { gfmStrikethrough } from 'micromark-extension-gfm-strikethrough';
import { gfmStrikethroughFromMarkdown } from 'mdast-util-gfm-strikethrough';
import { math } from 'micromark-extension-math';
import { mathFromMarkdown } from 'mdast-util-math';
export type Tag = 'paragraph' | 'heading' | 'codeBlock' | 'list' | 'item' | 'blockQuote' | 'table' | 'tableHead' | 'tableRow' | 'tableCell' | 'strong' | 'emphasis' | 'strikethrough' | 'link' | 'image';
export interface Range { start: number; end: number }
export type Event = ({ kind: 'start' | 'end'; tag: Tag; level?: number; ordered?: boolean; language?: string; href?: string }
  | { kind: 'text' | 'code' | 'inlineMath' | 'displayMath' | 'html' | 'inlineHtml'; value: string }
  | { kind: 'softBreak' | 'hardBreak' | 'rule' }
  | { kind: 'taskListMarker'; checked: boolean }) & { range: Range };
interface Node {
  type: string; value?: string; children?: Node[]; depth?: number; ordered?: boolean; start?: number | null;
  lang?: string | null; url?: string; identifier?: string; checked?: boolean | null; alt?: string | null;
  position?: { start: { offset?: number }; end: { offset?: number } };
}
export function parseEvents(source: string): Event[] {
  const root = fromMarkdown(source, {
    extensions: [gfmTable(), gfmTaskListItem(), gfmStrikethrough({ singleTilde: false }), math()],
    mdastExtensions: [gfmTableFromMarkdown(), gfmTaskListItemFromMarkdown(), gfmStrikethroughFromMarkdown(), mathFromMarkdown()],
  }) as Node;
  const result: Event[] = [], definitions = new Map<string, string>();
  const byteOffsets = new Map<number, number>([[0, 0]]); let offset = 0, byte = 0;
  for (const char of source) { offset += char.length; byte += Buffer.byteLength(char); byteOffsets.set(offset, byte); }
  const range = (node: Node): Range => ({ start: byteOffsets.get(node.position?.start.offset ?? 0) ?? 0,
    end: byteOffsets.get(node.position?.end.offset ?? source.length) ?? Buffer.byteLength(source) });
  const key = (value: string): string => value.replace(/\s+/gu, ' ').toLowerCase();
  function collect(node: Node): void { if (node.type === 'definition') definitions.set(key(node.identifier ?? ''), node.url ?? ''); for (const child of node.children ?? []) collect(child); }
  collect(root);
  function wrapped(node: Node, tag: Tag, extra: { level?: number; ordered?: boolean; language?: string; href?: string } = {}): void {
    result.push({ kind: 'start', tag, ...extra, range: range(node) });
    for (const child of node.children ?? []) visit(child);
    result.push({ kind: 'end', tag, ...extra, range: range(node) });
  }
  function visit(node: Node): void {
    const location = range(node);
    switch (node.type) {
      case 'root': for (const child of node.children ?? []) visit(child); break;
      case 'paragraph': wrapped(node, 'paragraph'); break;
      case 'heading': wrapped(node, 'heading', { level: node.depth ?? 1 }); break;
      case 'strong': wrapped(node, 'strong'); break;
      case 'emphasis': wrapped(node, 'emphasis'); break;
      case 'delete': wrapped(node, 'strikethrough'); break;
      case 'link': wrapped(node, 'link', { href: node.url ?? '' }); break;
      case 'linkReference': wrapped(node, 'link', { href: definitions.get(key(node.identifier ?? '')) ?? '' }); break;
      case 'image': case 'imageReference': result.push({ kind: 'start', tag: 'image', range: location },
        { kind: 'text', value: node.alt ?? '', range: location }, { kind: 'end', tag: 'image', range: location }); break;
      case 'list': wrapped(node, 'list', { ordered: node.ordered === true }); break;
      case 'listItem': {
        result.push({ kind: 'start', tag: 'item', range: location });
        if (typeof node.checked === 'boolean') result.push({ kind: 'taskListMarker', checked: node.checked, range: location });
        for (const child of node.children ?? []) visit(child); result.push({ kind: 'end', tag: 'item', range: location }); break;
      }
      case 'blockquote': wrapped(node, 'blockQuote'); break;
      case 'code': result.push({ kind: 'start', tag: 'codeBlock', language: node.lang ?? '', range: location },
        { kind: 'text', value: (node.value ?? '') + '\n', range: location }, { kind: 'end', tag: 'codeBlock', range: location }); break;
      case 'inlineCode': result.push({ kind: 'code', value: node.value ?? '', range: location }); break;
      case 'inlineMath': result.push({ kind: 'inlineMath', value: node.value ?? '', range: location }); break;
      case 'math': result.push({ kind: 'displayMath', value: node.value ?? '', range: location }); break;
      case 'break': result.push({ kind: 'hardBreak', range: location }); break;
      case 'thematicBreak': result.push({ kind: 'rule', range: location }); break;
      case 'html': result.push({ kind: 'html', value: node.value ?? '', range: location }); break;
      case 'text': {
        const text = node.value ?? '';
        // Pulldown emits SoftBreak separately. mdast's source range remains the
        // whole text node, including escapes used by extension preprocessing.
        const parts = text.split('\n');
        for (const [index, value] of parts.entries()) { if (index) result.push({ kind: 'softBreak', range: location }); if (value) result.push({ kind: 'text', value, range: location }); }
        break;
      }
      case 'table': {
        result.push({ kind: 'start', tag: 'table', range: location });
        for (const [index, row] of (node.children ?? []).entries()) {
          const tag = index === 0 ? 'tableHead' : 'tableRow'; result.push({ kind: 'start', tag, range: range(row) });
          for (const cell of row.children ?? []) wrapped(cell, 'tableCell'); result.push({ kind: 'end', tag, range: range(row) });
        }
        result.push({ kind: 'end', tag: 'table', range: location }); break;
      }
      case 'definition': break;
      default: throw new Error(`unsupported CommonMark event: ${node.type}`);
    }
  }
  visit(root); return result;
}
