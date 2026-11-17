import type { Box } from "../../services/docling/src/pdfium-source.mts";

export interface LegacySource {
  pageNo: number;
  bbox: Box;
  charspan: readonly [number, number];
}
export interface LegacyText {
  label: string;
  text: string;
  original: string;
  provenance: LegacySource[];
}
export interface LegacyTable {
  provenance: LegacySource[];
  rows: number;
  columns: number;
  cells: { row: number; column: number; text: string; rowSpan: number; columnSpan: number; bbox: Box }[];
}
export interface LegacyDocument {
  texts: LegacyText[];
  tables: LegacyTable[];
  pages: Map<number, { width: number; height: number }>;
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("DOCLING_BASELINE_INVALID expected object");
  return value as Record<string, unknown>;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("DOCLING_BASELINE_INVALID expected array");
  return value;
}
function number(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("DOCLING_BASELINE_INVALID expected number");
  return value;
}
function string(value: unknown): string {
  if (typeof value !== "string") throw new Error("DOCLING_BASELINE_INVALID expected string");
  return value;
}

export function decodeLegacyDocument(value: unknown): LegacyDocument {
  const input = object(value);
  const pages = new Map(Object.entries(object(input.pages)).map(([pageNo, value]) => {
    const size = object(object(value).size);
    return [Number(pageNo), { width: number(size.width), height: number(size.height) }] as const;
  }));
  function box(value: unknown, pageNo: number): Box {
    const input = object(value);
    const left = number(input.l);
    const top = number(input.t);
    const right = number(input.r);
    const bottom = number(input.b);
    if (input.coord_origin === "TOPLEFT") return [left, top, right, bottom];
    const page = pages.get(pageNo);
    if (input.coord_origin !== "BOTTOMLEFT" || !page) throw new Error("DOCLING_BASELINE_INVALID coordinate origin");
    return [left, page.height - top, right, page.height - bottom];
  }
  function provenance(value: unknown): LegacySource[] {
    return array(value).map((item) => {
      const input = object(item);
      const pageNo = number(input.page_no);
      const span = array(input.charspan);
      if (span.length !== 2 || !pages.has(pageNo)) throw new Error("DOCLING_BASELINE_INVALID source page or span");
      return { pageNo, bbox: box(input.bbox, pageNo), charspan: [number(span[0]), number(span[1])] };
    });
  }
  const texts = array(input.texts).map((value): LegacyText => {
    const input = object(value);
    return { label: string(input.label), text: string(input.text), original: string(input.orig), provenance: provenance(input.prov) };
  });
  const tables = array(input.tables).map((value): LegacyTable => {
    const input = object(value);
    const sources = provenance(input.prov);
    const data = object(input.data);
    return { provenance: sources, rows: number(data.num_rows), columns: number(data.num_cols),
      cells: array(data.table_cells).map((value) => {
        const input = object(value);
        return { row: number(input.start_row_offset_idx), column: number(input.start_col_offset_idx),
          text: string(input.text), rowSpan: number(input.row_span), columnSpan: number(input.col_span),
          bbox: box(input.bbox, sources[0]!.pageNo) };
      }) };
  });
  return { texts, tables, pages };
}
