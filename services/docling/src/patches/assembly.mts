/** Exact application hunks in vendored assemble.rs, keeping unchanged engine stages external. */
import { fragment, merge, paragraph, rotate, stamp } from './text-provenance.mts';
import type { PatchedNode, Region, TreeProv } from './text-provenance.mts';

export function located(location: readonly number[], node: PatchedNode): PatchedNode {
  if (node.kind === 'textProvenance') return { kind: 'textProvenance', fragments: node.fragments, inner: located(location, node.inner) };
  return { kind: 'located', location: [...location], inner: node };
}
export function stampPageNo(nodes: PatchedNode[], pageNo: number): void {
  const first = nodes[0]; if (first?.kind === 'pageInfo') first.pageNo = pageNo;
  for (const node of nodes) stamp(node, pageNo);
}
export function mergedTextFragments(regions: readonly Region[], regionTexts: readonly string[], merges: readonly (readonly number[])[], consumed: boolean[]) {
  const suffix = regions.map(() => ''); const fragments: TreeProv[][] = regions.map(() => []);
  for (const [head, children] of merges.entries()) for (const child of children) {
    const region = regions[child], headText = regionTexts[head], childText = regionTexts[child];
    if (!region || headText === undefined || childText === undefined || suffix[head] === undefined || fragments[head] === undefined) throw new Error('invalid original merge indices');
    const text = childText.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
    if (text) {
      const start = Array.from(headText).length + Array.from(suffix[head]).length + 1;
      fragments[head].push(fragment(region, start, start + Array.from(text).length)); suffix[head] += ` ${text}`;
    }
    consumed[child] = true;
  }
  return { suffix, fragments };
}
export function bodyParagraph(region: Region, original: string, escaped: string, mergedFragments: readonly TreeProv[]): PatchedNode {
  return { kind: 'textProvenance', fragments: [fragment(region, 0, Array.from(original).length), ...structuredClone(mergedFragments)],
    inner: { kind: 'paragraph', text: escaped } };
}
function rotateLocation(location: number[], quarterTurns: number): void {
  for (let turn = 0; turn < quarterTurns; turn++) {
    const [l, t, r, b] = location;
    if (l === undefined || t === undefined || r === undefined || b === undefined) throw new Error('invalid original location');
    location.splice(0, 4, 511 - b, l, 511 - t, r);
  }
}
export function rotateNodesToDisplay(nodes: PatchedNode[], rotation: number, width: number, height: number): void {
  const quarterTurns = Math.floor(rotation / 90), swap = quarterTurns % 2 === 1;
  function walk(node: PatchedNode): void {
    switch (node.kind) {
      case 'textProvenance': rotate(node.fragments, rotation, width, height); walk(node.inner); break;
      case 'pageInfo': if (swap) [node.width, node.height] = [node.height, node.width]; break;
      case 'located': rotateLocation(node.location, quarterTurns); walk(node.inner); break;
      case 'furniture': walk(node.inner); break;
      case 'group': case 'pictureChildren': for (const child of node.children) walk(child); break;
      case 'listItem': case 'formula': case 'chart': case 'table': if (node.location) rotateLocation(node.location, quarterTurns); break;
      case 'pageFurniture': rotateLocation(node.location, quarterTurns); break;
      default: break;
    }
  }
  for (const node of nodes) walk(node);
}
function looksLikeCaption(text: string): boolean {
  const head = Array.from(text.replace(/^\p{White_Space}+/u, '')).slice(0, 14).join('');
  return (head.startsWith('Fig') || head.startsWith('Table')) && /[0-9]/.test(head);
}
function paragraphIsOpen(text: string): boolean {
  const value = text.replace(/\p{White_Space}+$/u, ''); return Array.from(value).length >= 2 && /[a-z,\-\u00ad]$/u.test(value);
}
function isPictureNode(node: PatchedNode): boolean { return node.kind === 'picture' || node.kind === 'located' && node.inner.kind === 'picture'; }
function isFootnoteNode(node: PatchedNode): boolean { const inner = node.kind === 'located' ? node.inner : node; return inner.kind === 'labeledText' && inner.label === 'footnote'; }
function isMergeTrailer(node: PatchedNode): boolean {
  const text = paragraph(node);
  return isPictureNode(node) || ['pageFurniture', 'pageInfo', 'table', 'pictureChildren'].includes(node.kind)
    || node.kind === 'located' && node.inner.kind === 'table' || isFootnoteNode(node) || text !== null && looksLikeCaption(text);
}
export function mergeContinuations(nodes: PatchedNode[]): void {
  let index = 0;
  while (index + 1 < nodes.length) {
    const head = nodes[index]; if (!head) break; const value = paragraph(head);
    if (value === null || looksLikeCaption(value) || !paragraphIsOpen(value)) { index++; continue; }
    let next = index + 1;
    for (;;) {
      const trailer = nodes[next];
      if (trailer === undefined || !isMergeTrailer(trailer)) break;
      next++;
    }
    const tail = nodes[next], text = tail ? paragraph(tail) : null;
    const first = text === null ? '' : Array.from(text.replace(/^\p{White_Space}+/u, ''))[0] ?? '';
    if (!tail || text === null || !/\p{Lowercase}/u.test(first)) { index++; continue; }
    const a = value.replace(/\p{White_Space}+$/u, ''), b = text.replace(/^\p{White_Space}+/u, '');
    const hyphenated = a.endsWith('-') || a.endsWith('\u00ad');
    const combined = hyphenated ? a.slice(0, -1) + b : `${a} ${b}`;
    nodes[index] = merge(head, tail, combined, hyphenated); nodes.splice(next, 1);
  }
}
