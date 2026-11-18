import { DoclingError } from './error.mts';
import type { DoclingOverlayItem, DoclingOverlayRect, DoclingOverlayRegion, DoclingPageOverlay,
  DoclingPageSize, DoclingParseRunDetail, JsonValue } from './model.mts';

export const ITEM_COLLECTIONS = [
  ['texts', 'text'], ['tables', 'table'], ['pictures', 'picture'], ['groups', 'group'],
  ['key_value_items', 'key_value'], ['form_items', 'form'], ['field_items', 'field'], ['field_regions', 'field_region'],
] as const;
function object(value: JsonValue | undefined): Readonly<Record<string, JsonValue>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, JsonValue>> : null;
}
function unsigned(value: JsonValue | undefined): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= 18446744073709551615n;
}
/** serde_json::Value::as_f64 accepts both integer and floating-point JSON numbers. */
function float(value: JsonValue | undefined): number | null {
  if (typeof value !== 'number' && typeof value !== 'bigint') return null;
  const result = Number(value); return Number.isFinite(result) ? result : null;
}

export function buildPageOverlay(run: DoclingParseRunDetail, attachmentId: string, pageIndex: number): DoclingPageOverlay {
  if (run.attachmentId !== attachmentId) throw new DoclingError('Attachment', 'Docling 解析记录不属于当前附件');
  if (run.jsonContent === null) throw new DoclingError('InvalidResponse', 'Docling 解析记录没有 json_content');
  return buildDocumentOverlay(run.id, attachmentId, pageIndex, run.jsonContent);
}
export function buildDocumentOverlay(runId: string, attachmentId: string, pageIndex: number, document: JsonValue): DoclingPageOverlay {
  const pageSize = doclingPageSize(document, pageIndex);
  return { attachmentId, parseRunId: runId, pageIndex, pageSize, items: pageSize ? doclingPageItems(document, pageIndex, pageSize) : [] };
}
function doclingPageItems(document: JsonValue, pageIndex: number, pageSize: DoclingPageSize): DoclingOverlayItem[] {
  const root = object(document); const items: DoclingOverlayItem[] = [];
  for (const [collectionName, fallbackKind] of ITEM_COLLECTIONS) {
    const collection = root?.[collectionName];
    if (!Array.isArray(collection)) continue;
    for (const [index, item] of collection.entries()) {
      const regions = doclingItemRegions(item, pageIndex, pageSize);
      if (!regions.length) continue;
      const row = object(item);
      const rawRef = typeof row?.self_ref === 'string' ? row.self_ref : `#/${collectionName}/${index}`;
      const label = typeof row?.label === 'string' ? row.label : null;
      items.push({ id: rawRef, kind: label ?? fallbackKind, label, textPreview: textPreview(item), regions, rawRef });
    }
  }
  return items;
}
function doclingItemRegions(item: JsonValue, pageIndex: number, pageSize: DoclingPageSize): DoclingOverlayRegion[] {
  const provenance = object(item)?.prov;
  if (!Array.isArray(provenance)) return [];
  return provenance.flatMap(entry => {
    const row = object(entry); const pageNo = row?.page_no;
    if (!unsigned(pageNo) || pageNo === 0n || pageNo - 1n !== BigInt(pageIndex)) return [];
    const rect = normalizeDoclingBbox(row?.bbox, pageSize);
    return rect ? [{ pageIndex, rect }] : [];
  });
}
function doclingPageSize(document: JsonValue, pageIndex: number): DoclingPageSize | null {
  const pageNo = pageIndex + 1; const pages = object(document)?.pages;
  const map = object(pages);
  if (map && String(pageNo) in map) return pageSizeFromValue(map[String(pageNo)]);
  const values = Array.isArray(pages) ? pages : map ? Object.values(map) : [];
  return pageSizeFromValue(values.find(page => object(page)?.page_no === BigInt(pageNo)));
}
function pageSizeFromValue(page: JsonValue | undefined): DoclingPageSize | null {
  const size = object(object(page)?.size); const width = float(size?.width); const height = float(size?.height);
  return width !== null && height !== null && width > 0 && height > 0 ? { width, height } : null;
}
function normalizeDoclingBbox(value: JsonValue | undefined, pageSize: DoclingPageSize): DoclingOverlayRect | null {
  const bbox = object(value);
  if (!bbox) return null;
  const left = float(bbox.l), top = float(bbox.t), right = float(bbox.r), bottom = float(bbox.b);
  if (left === null || top === null || right === null || bottom === null) return null;
  const x0 = Math.min(left, right), x1 = Math.max(left, right), y0 = Math.min(top, bottom), y1 = Math.max(top, bottom);
  if (x1 <= x0 || y1 <= y0) return null;
  const normalizedY = bbox.coord_origin === 'BOTTOMLEFT' ? (pageSize.height - y1) / pageSize.height : y0 / pageSize.height;
  return clampRect({ x: x0 / pageSize.width, y: normalizedY, width: (x1 - x0) / pageSize.width, height: (y1 - y0) / pageSize.height });
}
function clampRect(rect: DoclingOverlayRect): DoclingOverlayRect | null {
  const clamp = (value: number): number => Math.max(0, Math.min(1, value));
  const x0 = clamp(rect.x), y0 = clamp(rect.y), x1 = clamp(rect.x + rect.width), y1 = clamp(rect.y + rect.height);
  return x1 <= x0 || y1 <= y0 ? null : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
function textPreview(item: JsonValue): string | null {
  const row = object(item);
  const primary = row && 'text' in row ? row.text : row?.orig;
  const fallback = object(row?.data)?.text;
  const value = typeof primary === 'string' ? primary : typeof fallback === 'string' ? fallback : null;
  if (value === null) return null;
  const normalized = value.split(/\p{White_Space}+/u).filter(Boolean).join(' ');
  return normalized ? Array.from(normalized).slice(0, 160).join('') : null;
}
