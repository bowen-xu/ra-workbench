/** Exact two application changes in docling-pdf assemble.rs; no model changes. */
export interface FormulaNode {
  kind: 'formula'; latex: string; orig: string; location: readonly [number, number, number, number];
}
export function keepExtractedRegion(label: string, text: string): boolean { return text.length > 0 || label === 'formula'; }
export function formulaNode(text: string, enrichment: { kind: string; latex?: string } | null,
  location: readonly [number, number, number, number]): FormulaNode {
  return { kind: 'formula', latex: enrichment?.kind === 'formula' ? enrichment.latex ?? '' : '', orig: text, location };
}
