// docling-pdf 2.45.7 assemble.rs:2816-2864,3637-3899 (MIT), including
// Research Assistant's original multi-fragment provenance additions.
import type {Box4, Node} from '../document.mts';
import type {Region} from '../layout/types.mts';
import {merge as mergeProvenance, rotate as rotateProvenance, type PatchedNode} from '../../patches/text-provenance.mts';
import {trimStart, trimEnd} from './text.mts';
export function normLoc(region: Region, pageWidth: number, pageHeight: number): Box4 {
  const q = (value: number, dimension: number): number => {
    if (dimension <= 0) return 0;
    const raw = 512 * value / dimension;
    // Rust's float-to-i64 conversion is saturating, including NaN -> 0.
    return Number.isNaN(raw) ? 0 : Math.max(0, Math.min(511, Math.sign(raw) * Math.floor(Math.abs(raw) + 0.5)));
  };
  return [q(region.l, pageWidth), q(region.t, pageHeight), q(region.r, pageWidth), q(region.b, pageHeight)];
}
export function located(location: Box4, node: Node): Node {
  return node.kind === 'textProvenance' ? {kind: 'textProvenance', fragments: node.fragments, inner: located(location, node.inner)}
    : {kind: 'located', location: [...location], inner: node};
}
export function stampPageNo(nodes: Node[], pageNo: number): void {
  const first = nodes[0]; if (first?.kind === 'pageInfo') first.pageNo = pageNo;
  const stamp = (node: Node): void => {
    switch (node.kind) {
      case 'textProvenance': for (const fragment of node.fragments) if (fragment.pageNo === 0) fragment.pageNo = pageNo; stamp(node.inner); break;
      case 'located': case 'furniture': stamp(node.inner); break;
      case 'group': case 'pictureChildren': for (const child of node.children) stamp(child); break;
    }
  };
  for (const node of nodes) stamp(node);
}
export function rotateNodesToDisplay(nodes: Node[], rotation: number, width: number, height: number): void {
  const turns = Math.floor(rotation / 90), swap = turns % 2 === 1;
  const rotateLocation = (location: Box4): void => {
    for (let i = 0; i < turns; i++) {
      const [l, t, r, b] = location;
      location.splice(0, 4, 511 - b, l, 511 - t, r);
    }
  };
  const walk = (node: Node): void => {
    switch (node.kind) {
      case 'textProvenance': rotateProvenance(node.fragments, rotation, width, height); walk(node.inner); break;
      case 'pageInfo': if (swap) [node.width, node.height] = [node.height, node.width]; break;
      case 'located': rotateLocation(node.location); walk(node.inner); break;
      case 'furniture': walk(node.inner); break;
      case 'group': case 'pictureChildren': for (const child of node.children) walk(child); break;
      case 'listItem': case 'formula': case 'chart': if (node.location !== null) rotateLocation(node.location); break;
      case 'pageFurniture': rotateLocation(node.location); break;
      case 'table': if (node.table.location !== null) rotateLocation(node.table.location); break;
    }
  };
  for (const node of nodes) walk(node);
}
export function looksLikeCaption(text: string): boolean {
  const head = Array.from(trimStart(text)).slice(0, 14).join('');
  return (head.startsWith('Fig') || head.startsWith('Table')) && /[0-9]/u.test(head);
}
export function paragraphIsOpen(text: string): boolean {
  const value = trimEnd(text); return Array.from(value).length >= 2 && /[a-z,\-\u00ad]$/u.test(value);
}
export function asParagraph(node: Node): string | null {
  return node.kind === 'paragraph' ? node.text : node.kind === 'located' || node.kind === 'textProvenance' ? asParagraph(node.inner) : null;
}
export function isPictureNode(node: Node): boolean {return node.kind === 'picture' || node.kind === 'located' && node.inner.kind === 'picture';}
export function isFootnoteNode(node: Node): boolean {
  const inner = node.kind === 'located' ? node.inner : node; return inner.kind === 'labeledText' && inner.label === 'footnote';
}
export function isMergeTrailer(node: Node): boolean {
  const paragraph = asParagraph(node);
  return isPictureNode(node) || ['pageFurniture', 'pageInfo', 'table', 'pictureChildren'].includes(node.kind)
    || node.kind === 'located' && node.inner.kind === 'table' || isFootnoteNode(node) || paragraph !== null && looksLikeCaption(paragraph);
}
/** Only the paragraph wrapper chain is projected into the existing patch;
 * every other full document variant stays owned by document.mts. */
function paragraphPatch(node: Node): PatchedNode {
  switch (node.kind) {
    case 'paragraph': return {kind: 'paragraph', text: node.text};
    case 'located': return {kind: 'located', location: [...node.location], inner: paragraphPatch(node.inner)};
    case 'textProvenance': return {kind: 'textProvenance', fragments: node.fragments, inner: paragraphPatch(node.inner)};
    default: throw new TypeError('paragraph provenance projection requires a paragraph wrapper chain');
  }
}
export function fullParagraph(node: PatchedNode): Node {
  switch (node.kind) {
    case 'paragraph': return {kind: 'paragraph', text: node.text};
    case 'located': return {kind: 'located', location: node.location as Box4, inner: fullParagraph(node.inner)};
    case 'textProvenance': return {kind: 'textProvenance', fragments: node.fragments, inner: fullParagraph(node.inner)};
    default: throw new TypeError('paragraph provenance patch returned a different node kind');
  }
}
export function mergeContinuations(nodes: Node[]): void {
  let index = 0;
  while (index + 1 < nodes.length) {
    const head = nodes[index]!, text = asParagraph(head);
    if (text === null || looksLikeCaption(text) || !paragraphIsOpen(text)) {index++; continue;}
    let next = index + 1;
    while (nodes[next] !== undefined && isMergeTrailer(nodes[next]!)) next++;
    const tail = nodes[next], continuation = tail === undefined ? null : asParagraph(tail);
    if (tail === undefined || continuation === null || !/^\p{Lowercase}/u.test(trimStart(continuation))) {index++; continue;}
    const a = trimEnd(text), b = trimStart(continuation), hyphenated = a.endsWith('-') || a.endsWith('\u00ad');
    const merged = hyphenated ? `${a.slice(0, -1)}${b}` : `${a} ${b}`;
    nodes[index] = fullParagraph(mergeProvenance(paragraphPatch(head), paragraphPatch(tail), merged, hyphenated));
    nodes.splice(next, 1);
  }
}
export function holdStart(nodes: readonly Node[]): number {
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index]!; if (isMergeTrailer(node)) continue;
    const text = asParagraph(node); return text !== null && paragraphIsOpen(text) ? index : nodes.length;
  }
  return nodes.length;
}
export class StreamAssembler {
  private pending: Node[] = [];
  push(nodes: Node[]): Node[] {
    this.pending.push(...nodes); mergeContinuations(this.pending);
    const cut = holdStart(this.pending), flushed = this.pending.slice(0, cut);
    this.pending = this.pending.slice(cut); return flushed;
  }
  finish(): Node[] {const nodes = this.pending; this.pending = []; return nodes;}
}
