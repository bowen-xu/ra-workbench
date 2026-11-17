import type { Box } from "./pdfium-source.mts";

export interface SourceFragment {
  text: string;
  pageNo: number;
  bbox: Box;
}
export interface Provenance {
  page_no: number;
  bbox: { l: number; t: number; r: number; b: number; coord_origin: "TOPLEFT" };
  charspan: readonly [number, number];
}

/** Character spans count Unicode scalar values, preserving every original fragment. */
export function mergeSourceFragments(fragments: readonly SourceFragment[], separator: string) {
  let text = "";
  let offset = 0;
  const prov: Provenance[] = [];
  for (const [index, fragment] of fragments.entries()) {
    if (index > 0) {
      text += separator;
      offset += [...separator].length;
    }
    const length = [...fragment.text].length;
    const [l, t, r, b] = fragment.bbox;
    prov.push({ page_no: fragment.pageNo, bbox: { l, t, r, b, coord_origin: "TOPLEFT" }, charspan: [offset, offset + length] });
    text += fragment.text;
    offset += length;
  }
  return { text, prov };
}
