// DoclingDocument JSON boundary derived from docling-core 2.45.7 (MIT).
import type { Box } from "./pdfium-source.mts";
export interface TextFragment { pageNo: number; bbox: Box; charspan: [number, number] }
export interface DocumentText {
  label: string; text: string; orig?: string; fragments: TextFragment[];
  level?: number; marker?: string; enumerated?: boolean; hyperlink?: string;
  codeLanguage?: string;
}
export interface DocumentTableCell {
  text: string; bbox: Box; row: number; column: number; rowSpan: number; columnSpan: number;
  columnHeader?: boolean; rowHeader?: boolean; rowSection?: boolean;
}
export type DocumentNode =
  | { kind: "text"; value: DocumentText }
  | { kind: "picture"; fragments: TextFragment[]; caption?: DocumentText }
  | { kind: "table"; fragments: TextFragment[]; rows: number; columns: number; cells: DocumentTableCell[]; caption?: DocumentText };
const round = (value: number) => Math.round(value * 100) / 100;
export class DoclingDocument {
  readonly pages = new Map<number, { width: number; height: number }>();
  readonly nodes: DocumentNode[] = [];
  constructor(readonly name: string) {}
  addPage(pageNo: number, width: number, height: number): void { if (!this.pages.has(pageNo)) this.pages.set(pageNo, { width, height }); }
  exportToJsonValue(): Record<string, unknown> {
    const texts: Record<string, unknown>[] = [], pictures: Record<string, unknown>[] = [], tables: Record<string, unknown>[] = [];
    const children: { $ref: string }[] = [];
    const provenance = (fragments: TextFragment[]) => fragments.map((fragment) => {
      const size = this.pages.get(fragment.pageNo);
      const [l, t, r, b] = fragment.bbox;
      return { page_no: fragment.pageNo, bbox: { l: round(Math.max(0, Math.min(size?.width ?? Infinity, l))),
        t: round(Math.max(0, Math.min(size?.height ?? Infinity, t))), r: round(Math.max(0, Math.min(size?.width ?? Infinity, r))),
        b: round(Math.max(0, Math.min(size?.height ?? Infinity, b))), coord_origin: "TOPLEFT" }, charspan: fragment.charspan };
    });
    const addText = (value: DocumentText, parent: string) => {
      const ref = `#/texts/${texts.length}`;
      const item: Record<string, unknown> = { self_ref: ref, parent: { $ref: parent }, children: [], content_layer: "body",
        label: value.label, prov: provenance(value.fragments), orig: value.orig ?? value.text, text: value.text };
      if (value.level !== undefined) item.level = value.level;
      if (value.marker !== undefined) item.marker = value.marker;
      if (value.enumerated !== undefined) item.enumerated = value.enumerated;
      if (value.hyperlink !== undefined) item.hyperlink = value.hyperlink;
      if (value.codeLanguage !== undefined) item.code_language = value.codeLanguage;
      texts.push(item); return { $ref: ref };
    };
    for (const node of this.nodes) {
      if (node.kind === "text") { children.push(addText(node.value, "#/body")); continue; }
      const bucket = node.kind === "table" ? tables : pictures;
      const ref = `#/${node.kind === "table" ? "tables" : "pictures"}/${bucket.length}`;
      const item: Record<string, unknown> = { self_ref: ref, parent: { $ref: "#/body" }, children: [], content_layer: "body",
        label: node.kind, prov: provenance(node.fragments), captions: node.caption ? [addText(node.caption, ref)] : [], references: [], footnotes: [] };
      if (node.kind === "table") item.data = { num_rows: node.rows, num_cols: node.columns, table_cells: node.cells.map((cell) => ({
        bbox: { l: round(cell.bbox[0]), t: round(cell.bbox[1]), r: round(cell.bbox[2]), b: round(cell.bbox[3]), coord_origin: "TOPLEFT" },
        row_span: cell.rowSpan, col_span: cell.columnSpan, start_row_offset_idx: cell.row, end_row_offset_idx: cell.row + cell.rowSpan,
        start_col_offset_idx: cell.column, end_col_offset_idx: cell.column + cell.columnSpan, text: cell.text,
        column_header: cell.columnHeader ?? false, row_header: cell.rowHeader ?? false, row_section: cell.rowSection ?? false,
      })) };
      bucket.push(item); children.push({ $ref: ref });
    }
    return { schema_name: "DoclingDocument", version: "1.10.0", name: this.name, origin: null,
      furniture: { self_ref: "#/furniture", children: [], content_layer: "furniture", name: "_root_", label: "unspecified" },
      body: { self_ref: "#/body", children, content_layer: "body", name: "_root_", label: "unspecified" }, groups: [], texts, pictures, tables,
      key_value_items: [], pages: Object.fromEntries([...this.pages].map(([pageNo, size]) => [String(pageNo), { size, page_no: pageNo }])) };
  }
}
/** Parser revision 2 preserves all fragments when removing a cross-page wrap hyphen. */
export function mergeParagraphs(head: DocumentText, tail: DocumentText): DocumentText {
  const a = head.text.trimEnd(), b = tail.text.trimStart();
  const hyphenated = /[-\u00ad]$/.test(a);
  const headLength = [...a].length - Number(hyphenated);
  const trimmed = [...tail.text].length - [...b].length;
  const offset = headLength + Number(!hyphenated);
  return { ...head, text: hyphenated ? a.slice(0, -1) + b : `${a} ${b}`, fragments: [
    ...head.fragments.map((p) => ({ ...p, charspan: p.charspan.map((v) => Math.min(v, headLength)) as [number, number] })),
    ...tail.fragments.map((p) => ({ ...p, charspan: p.charspan.map((v) => offset + Math.max(0, v - trimmed)) as [number, number] })),
  ] };
}
export function mergeContinuations(nodes: DocumentNode[]): void {
  let i = 0;
  while (i + 1 < nodes.length) {
    const head = nodes[i]!;
    if (head.kind !== "text" || head.value.label !== "text" || !/^.+[a-z,\-\u00ad]$/s.test(head.value.text.trimEnd()) || /^(Fig|Table).{0,12}\d/.test(head.value.text)) { i++; continue; }
    let next = i + 1;
    while (next < nodes.length) {
      const item = nodes[next]!;
      if (item.kind !== "text" || ["page_header", "page_footer", "footnote"].includes(item.value.label) || /^(Fig|Table).{0,12}\d/.test(item.value.text)) next++;
      else break;
    }
    const tail = nodes[next];
    if (!tail || tail.kind !== "text" || tail.value.label !== "text" || !/^\p{Ll}/u.test(tail.value.text.trimStart())) { i++; continue; }
    head.value = mergeParagraphs(head.value, tail.value); nodes.splice(next, 1);
  }
}
