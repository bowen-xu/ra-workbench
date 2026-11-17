import { provenanceJson } from './text-provenance.mts';
import type { PatchedNode, TreeProv } from './text-provenance.mts';

/** Original Node::TextProvenance branch, used by both original JSON export paths. */
export interface JsonProvenanceSink {
  pendingExact: TreeProv | null;
  addNode(node: PatchedNode, parent: string): string | null;
  textValue(index: number): Record<string, unknown>;
}
export function addTextProvenance(sink: JsonProvenanceSink,
  node: Extract<PatchedNode, { kind: 'textProvenance' }>, parent: string): string | null {
  const only = node.fragments.length === 1 ? node.fragments[0] : undefined;
  if (only) {
    sink.pendingExact = only;
    try { return sink.addNode(node.inner, parent); }
    finally { sink.pendingExact = null; }
  }
  const result = sink.addNode(node.inner, parent), match = result === null ? null : /^#\/texts\/(\d+)$/.exec(result);
  if (match?.[1]) sink.textValue(Number(match[1])).prov = provenanceJson(node.fragments);
  return result;
}
/** Non-JSON renderers remain transparent and render the original inner node once. */
export function renderTextProvenance<Value>(node: Extract<PatchedNode, { kind: 'textProvenance' }>, render: (inner: PatchedNode) => Value): Value {
  return render(node.inner);
}
