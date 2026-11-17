import type { PatchedNode } from './text-provenance.mts';

/** Original Document::tables/tables_mut unwrap the same four provenance wrappers. */
export function* tables(nodes: readonly PatchedNode[]): Generator<Extract<PatchedNode, { kind: 'table' }>> {
  function unwrap(node: PatchedNode): Extract<PatchedNode, { kind: 'table' }> | null {
    if (node.kind === 'table') return node;
    if (node.kind === 'located' || node.kind === 'prov' || node.kind === 'textProvenance' || node.kind === 'track') return unwrap(node.inner);
    return null;
  }
  for (const node of nodes) { const table = unwrap(node); if (table) yield table; }
}

export function forEachPictureMut(nodes: PatchedNode[], visit: (picture: Extract<PatchedNode, { kind: 'picture' }>) => void): void {
  for (const node of nodes) {
    if (node.kind === 'picture') visit(node);
    else if (node.kind === 'group' || node.kind === 'pictureChildren') forEachPictureMut(node.children, visit);
    else if ('inner' in node && ['located', 'prov', 'textProvenance', 'track', 'furniture', 'commented', 'doclangOnly'].includes(node.kind)) forEachPictureMut([node.inner], visit);
    else if (node.kind === 'table' && node.cellBlocks) for (const row of node.cellBlocks) for (const cell of row) forEachPictureMut(cell, visit);
  }
}
/** Shared exact TextProvenance arms in chunker, Markdown, DocLang, LaTeX and redaction. */
export function consumeTransparent<Value>(node: Extract<PatchedNode, { kind: 'textProvenance' }>, consume: (inner: PatchedNode) => Value): Value {
  return consume(node.inner);
}
/** Markdown's inline/plain-node classifier treats this wrapper as a block. */
export function textProvenanceIsInline(): false { return false; }
