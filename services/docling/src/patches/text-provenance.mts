/** Application-owned docling-pdf text_provenance.rs patch at the fixed source ref. */
export interface TreeProv { pageNo: number; bbox: [number, number, number, number]; bottomLeft: boolean; charspan: [number, number] }
export type PatchedNode =
  | { kind: 'paragraph'; text: string }
  | { kind: 'located'; location: number[]; inner: PatchedNode }
  | { kind: 'furniture' | 'prov' | 'track' | 'commented' | 'doclangOnly'; inner: PatchedNode }
  | { kind: 'textProvenance'; fragments: TreeProv[]; inner: PatchedNode }
  | { kind: 'group' | 'pictureChildren'; children: PatchedNode[] }
  | { kind: 'pageInfo'; pageNo: number; width: number; height: number }
  | { kind: 'listItem' | 'formula' | 'chart'; location: number[] | null; value: unknown }
  | { kind: 'pageFurniture'; location: number[]; value: unknown }
  | { kind: 'table'; location: number[] | null; cellBlocks?: PatchedNode[][][]; value: unknown }
  | { kind: 'picture'; value: unknown }
  | { kind: 'labeledText'; label: string; text: string; value: unknown }
  | { kind: 'opaque'; value: unknown };
export interface Region { l: number; t: number; r: number; b: number }
export function fragment(region: Region, start: number, end: number): TreeProv {
  return { pageNo: 0, bbox: [region.l, region.t, region.r, region.b], bottomLeft: false, charspan: [start, end] };
}
export function stamp(node: PatchedNode, pageNo: number): void {
  switch (node.kind) {
    case 'textProvenance': for (const item of node.fragments) if (item.pageNo === 0) item.pageNo = pageNo; stamp(node.inner, pageNo); break;
    case 'located': case 'furniture': stamp(node.inner, pageNo); break;
    case 'group': case 'pictureChildren': for (const child of node.children) stamp(child, pageNo); break;
    default: break;
  }
}
export function rotate(fragments: TreeProv[], rotation: number, width: number, height: number): void {
  for (const item of fragments) {
    const [l, t, r, b] = item.bbox;
    item.bbox = rotation === 90 ? [height - b, l, height - t, r] : rotation === 180 ? [width - r, height - b, width - l, height - t]
      : rotation === 270 ? [t, width - r, b, width - l] : [l, t, r, b];
  }
}
export function paragraph(node: PatchedNode): string | null {
  if (node.kind === 'paragraph') return node.text;
  return node.kind === 'located' || node.kind === 'textProvenance' ? paragraph(node.inner) : null;
}
function fragments(node: PatchedNode): TreeProv[] {
  if (node.kind === 'textProvenance') return structuredClone(node.fragments);
  return node.kind === 'located' ? fragments(node.inner) : [];
}
function replaceText(node: PatchedNode, text: string): PatchedNode {
  if (node.kind === 'located') return { kind: 'located', location: [...node.location], inner: replaceText(node.inner, text) };
  if (node.kind === 'textProvenance') return replaceText(node.inner, text);
  return { kind: 'paragraph', text };
}
export function unescapeText(value: string): string { return value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').replaceAll('\\_', '_'); }
function trimEnd(value: string): string { return value.replace(/\p{White_Space}+$/u, ''); }
function trimStart(value: string): string { return value.replace(/^\p{White_Space}+/u, ''); }
export function merge(head: PatchedNode, tail: PatchedNode, text: string, hyphenated: boolean): PatchedNode {
  const headLength = Math.max(0, Array.from(unescapeText(trimEnd(paragraph(head) ?? ''))).length - Number(hyphenated));
  const tailText = unescapeText(paragraph(tail) ?? ''); const trim = Array.from(tailText).length - Array.from(trimStart(tailText)).length;
  const offset = headLength + Number(!hyphenated); const provenance = fragments(head);
  for (const item of provenance) item.charspan = [Math.min(item.charspan[0], headLength), Math.min(item.charspan[1], headLength)];
  for (const item of fragments(tail)) { item.charspan = [offset + Math.max(0, item.charspan[0] - trim), offset + Math.max(0, item.charspan[1] - trim)]; provenance.push(item); }
  const inner = replaceText(head, text); return provenance.length ? { kind: 'textProvenance', fragments: provenance, inner } : inner;
}

/** Original core JSON patch: serialize every source slot, without coalescing boxes. */
export function provenanceJson(fragments: readonly TreeProv[]) {
  const round = (value: number): number | null => Number.isFinite(value) ? Math.sign(value) * Math.round(Math.abs(value) * 100) / 100 : null;
  return fragments.map(item => ({ page_no: item.pageNo, bbox: { l: round(item.bbox[0]), t: round(item.bbox[1]), r: round(item.bbox[2]), b: round(item.bbox[3]),
    coord_origin: item.bottomLeft ? 'BOTTOMLEFT' : 'TOPLEFT' }, charspan: [...item.charspan] }));
}
/** Non-JSON exporters see the original inner node exactly once. */
export function transparentNode(node: PatchedNode): PatchedNode { return node.kind === 'textProvenance' ? transparentNode(node.inner) : node; }
