/** Bounded SQLite JSONB projections for large Docling parses (page ranges, outline, compact reading text). */
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../storage/connection.mts';
import { DoclingError } from './error.mts';
import { ITEM_COLLECTIONS } from './overlay.mts';

export interface DoclingPageRangeProjection {
  readonly document: JsonValue;
  readonly projectedJson: string;
  readonly totalPages: number;
  readonly matchedItems: number;
}

export interface DoclingOutlineSection {
  readonly page: number;
  readonly label: string;
  readonly text: string;
  readonly ref: string;
}

export interface DoclingDocumentOutline {
  readonly totalPages: number;
  readonly textCount: number;
  readonly tableCount: number;
  readonly pictureCount: number;
  readonly sections: readonly DoclingOutlineSection[];
}

export interface DoclingCompactTextProjection {
  readonly text: string;
  readonly totalPages: number;
  readonly matchedItems: number;
}

const TOTAL_PAGES_SQL = `coalesce(
  (select max(cast(json_extract(p.value, '$.page_no') as integer))
   from doc, json_each(doc.value, '$.pages') p
   where p.type = 'object' and json_type(p.value, '$.page_no') = 'integer'),
  (select count(*) from doc, json_each(doc.value, '$.pages') p where p.type = 'object'),
  0
)`;

function wrapSqlError(runId: string, cause: unknown): never {
  if (String(cause).includes('malformed JSON')) {
    throw new DoclingError('InvalidResponse', `docling_projection_invalid_json：run=${runId}；${String(cause)}`, { cause });
  }
  throw new DoclingError('Database', String(cause), { cause });
}

function validatePageBounds(startPage: number, endPage: number): void {
  if (!Number.isSafeInteger(startPage) || !Number.isSafeInteger(endPage) || startPage < 0 || endPage < startPage) {
    throw new DoclingError('InvalidResponse', '无效的 Docling 页码范围。');
  }
}

/** Project only pages in [startPage, endPage] (0-based inclusive) inside SQLite JSONB, stripping inline base64 image URIs. */
export async function projectPageRange(
  db: Connection,
  runId: string,
  startPage: number,
  endPage: number,
): Promise<DoclingPageRangeProjection> {
  validatePageBounds(startPage, endPage);
  const startNo = startPage + 1;
  const endNo = endPage + 1;

  const fields = [
    `'pages',json((select coalesce(json_group_array(json(json_remove(p.value, '$.image'))), json('[]'))
      from doc, json_each(doc.value, '$.pages') p
      where p.type = 'object'
        and json_type(p.value, '$.page_no') = 'integer'
        and json_extract(p.value, '$.page_no') between ?2 and ?3))`,
  ];

  const countExprs: string[] = [];
  for (const [collection] of ITEM_COLLECTIONS) {
    const predicate = `exists(
      select 1 from json_each(case when json_type(obj, '$.prov') = 'array' then json_extract(obj, '$.prov') else '[]' end) prov
      where prov.type = 'object'
        and json_type(prov.value, '$.page_no') = 'integer'
        and json_extract(prov.value, '$.page_no') between ?2 and ?3
    )`;
    const withRef = `case when json_type(obj, '$.self_ref') = 'text' then obj else json_set(obj, '$.self_ref', '#/${collection}/' || original_index) end`;
    const cleanedObj = `case when json_type(${withRef}, '$.image.uri') = 'text' then json_remove(${withRef}, '$.image.uri') else ${withRef} end`;
    fields.push(`'${collection}',json((select coalesce(json_group_array(json(${cleanedObj})), json('[]'))
      from (select item.key as original_index, case when item.type = 'object' then item.value else '{}' end as obj
            from doc, json_each(case when json_type(doc.value, '$.${collection}') = 'array' then json_extract(doc.value, '$.${collection}') else '[]' end) item)
      where ${predicate}))`);
    countExprs.push(`(select count(*)
      from (select case when item.type = 'object' then item.value else '{}' end as obj
            from doc, json_each(case when json_type(doc.value, '$.${collection}') = 'array' then json_extract(doc.value, '$.${collection}') else '[]' end) item)
      where ${predicate})`);
  }

  let row: { projected: string; total_pages: number | bigint; matched_items: number | bigint } | undefined;
  try {
    row = await db.get<{ projected: string; total_pages: number | bigint; matched_items: number | bigint }>(
      `with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id = ?1)
       select json_object(${fields.join(',')}) as projected,
              ${TOTAL_PAGES_SQL} as total_pages,
              (${countExprs.join(' + ')}) as matched_items
       from doc`,
      [runId, startNo, endNo],
    );
  } catch (cause) {
    wrapSqlError(runId, cause);
  }
  if (!row) throw new DoclingError('ParseRunNotFound');
  let document: JsonValue;
  try {
    document = decodeJsonValue(Buffer.from(row.projected, 'utf8'));
  } catch (cause) {
    throw new DoclingError('InvalidResponse', String(cause), { cause });
  }
  return {
    document,
    projectedJson: row.projected,
    totalPages: Number(row.total_pages ?? 0),
    matchedItems: Number(row.matched_items ?? 0),
  };
}

/** Lightweight total page count without hydrating the full Docling JSON in Node. */
export async function countDocumentPages(db: Connection, runId: string): Promise<number> {
  try {
    const row = await db.get<{ total_pages: number | bigint }>(
      `with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id = ?1)
       select ${TOTAL_PAGES_SQL} as total_pages from doc`,
      [runId],
    );
    return Number(row?.total_pages ?? 0);
  } catch (cause) {
    wrapSqlError(runId, cause);
  }
}

/**
 * Strip inline base64 image payloads (`pages[*].image` and `*[*].image.uri`) from the full
 * Docling JSON inside SQLite JSONB. A 500-page textbook with 150+ embedded PNGs typically
 * shrinks from 30–80 MiB down to ~2–4 MiB while retaining all text, tables, bboxes, and refs.
 */
export async function projectStrippedFullDocument(
  db: Connection,
  runId: string,
): Promise<{ readonly projectedJson: string; readonly totalPages: number }> {
  const fields = [
    `'pages',json((select coalesce(json_group_array(json(case when p.type = 'object' then json_remove(p.value, '$.image') else p.value end)), json('[]'))
      from doc, json_each(case when json_type(doc.value, '$.pages') in ('array', 'object') then json_extract(doc.value, '$.pages') else '[]' end) p
      where p.type = 'object'))`,
  ];
  for (const [collection] of ITEM_COLLECTIONS) {
    const withRef = `case when json_type(obj, '$.self_ref') = 'text' then obj else json_set(obj, '$.self_ref', '#/${collection}/' || original_index) end`;
    const cleanedObj = `case when json_type(${withRef}, '$.image.uri') = 'text' then json_remove(${withRef}, '$.image.uri') else ${withRef} end`;
    fields.push(`'${collection}',json((select coalesce(json_group_array(json(${cleanedObj})), json('[]'))
      from (select item.key as original_index, case when item.type = 'object' then item.value else '{}' end as obj
            from doc, json_each(case when json_type(doc.value, '$.${collection}') = 'array' then json_extract(doc.value, '$.${collection}') else '[]' end) item
            where item.type = 'object')))`);
  }
  let row: { projected: string; total_pages: number | bigint } | undefined;
  try {
    row = await db.get<{ projected: string; total_pages: number | bigint }>(
      `with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id = ?1)
       select json_object(${fields.join(',')}) as projected,
              ${TOTAL_PAGES_SQL} as total_pages
       from doc`,
      [runId],
    );
  } catch (cause) {
    wrapSqlError(runId, cause);
  }
  if (!row) throw new DoclingError('ParseRunNotFound');
  return {
    projectedJson: row.projected,
    totalPages: Number(row.total_pages ?? 0),
  };
}

/** Recursively strip inline `data:` image URIs from an already-decoded Docling JSON object. */
export function stripInlineImageUris(document: JsonValue): JsonValue {
  if (document === null || typeof document !== 'object' || Array.isArray(document)) return document;
  const root = document as Readonly<Record<string, JsonValue>>;
  const result: Record<string, JsonValue> = { ...root };
  if (result.pages !== undefined && result.pages !== null && typeof result.pages === 'object') {
    if (Array.isArray(result.pages)) {
      result.pages = result.pages.map(p => {
        if (p !== null && typeof p === 'object' && !Array.isArray(p) && 'image' in p) {
          const copy = { ...(p as Record<string, JsonValue>) };
          delete copy.image;
          return copy;
        }
        return p;
      });
    } else {
      const nextPages: Record<string, JsonValue> = {};
      for (const [k, p] of Object.entries(result.pages as Record<string, JsonValue>)) {
        if (p !== null && typeof p === 'object' && !Array.isArray(p) && 'image' in p) {
          const copy = { ...(p as Record<string, JsonValue>) };
          delete copy.image;
          nextPages[k] = copy;
        } else {
          nextPages[k] = p;
        }
      }
      result.pages = nextPages;
    }
  }
  for (const [collection] of ITEM_COLLECTIONS) {
    const arr = result[collection];
    if (!Array.isArray(arr)) continue;
    let changed = false;
    const mapped = arr.map(entry => {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
      const obj = entry as Readonly<Record<string, JsonValue>>;
      const img = obj.image;
      if (img !== null && img !== undefined && typeof img === 'object' && !Array.isArray(img) && 'uri' in img) {
        changed = true;
        const imgCopy = { ...(img as Record<string, JsonValue>) };
        delete imgCopy.uri;
        return { ...obj, image: imgCopy };
      }
      return entry;
    });
    if (changed) result[collection] = mapped;
  }
  return result;
}

/** Extract page count, element totals, and section headers for navigating large PDFs. */
export async function projectOutline(db: Connection, runId: string): Promise<DoclingDocumentOutline> {
  let summaryRow: {
    total_pages: number | bigint;
    text_count: number | bigint;
    table_count: number | bigint;
    picture_count: number | bigint;
  } | undefined;
  let sectionRows: { page_no: number | bigint; label: string; text: string; ref: string }[];
  try {
    summaryRow = await db.get(
      `with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id = ?1)
       select ${TOTAL_PAGES_SQL} as total_pages,
              case when json_type(doc.value, '$.texts') = 'array' then json_array_length(doc.value, '$.texts') else 0 end as text_count,
              case when json_type(doc.value, '$.tables') = 'array' then json_array_length(doc.value, '$.tables') else 0 end as table_count,
              case when json_type(doc.value, '$.pictures') = 'array' then json_array_length(doc.value, '$.pictures') else 0 end as picture_count
       from doc`,
      [runId],
    );
    if (!summaryRow) throw new DoclingError('ParseRunNotFound');
    sectionRows = await db.all(
      `with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id = ?1)
       select coalesce(
                (select cast(json_extract(prov.value, '$.page_no') as integer)
                 from json_each(case when json_type(item.value, '$.prov') = 'array' then json_extract(item.value, '$.prov') else '[]' end) prov
                 where prov.type = 'object' and json_type(prov.value, '$.page_no') = 'integer'
                 limit 1),
                0
              ) as page_no,
              coalesce(json_extract(item.value, '$.label'), 'text') as label,
              coalesce(
                case when json_type(item.value, '$.text') = 'text' and length(trim(json_extract(item.value, '$.text'))) > 0
                     then json_extract(item.value, '$.text') end,
                case when json_type(item.value, '$.orig') = 'text' and length(trim(json_extract(item.value, '$.orig'))) > 0
                     then json_extract(item.value, '$.orig') end,
                ''
              ) as text,
              case when json_type(item.value, '$.self_ref') = 'text'
                   then json_extract(item.value, '$.self_ref')
                   else '#/texts/' || item.key end as ref
       from doc,
            json_each(case when json_type(doc.value, '$.texts') = 'array' then json_extract(doc.value, '$.texts') else '[]' end) item
       where item.type = 'object'
         and lower(coalesce(json_extract(item.value, '$.label'), '')) in ('title', 'section_header', 'document_index')
       order by page_no asc, cast(item.key as integer) asc
       limit 1000`,
      [runId],
    );
  } catch (cause) {
    if (cause instanceof DoclingError) throw cause;
    wrapSqlError(runId, cause);
  }
  const sections: DoclingOutlineSection[] = [];
  for (const row of sectionRows) {
    const cleaned = String(row.text ?? '').replace(/\s+/gu, ' ').trim();
    if (!cleaned) continue;
    sections.push({
      page: Number(row.page_no ?? 0),
      label: String(row.label ?? 'section_header'),
      text: cleaned.length > 240 ? `${cleaned.slice(0, 240)}…` : cleaned,
      ref: String(row.ref),
    });
  }
  return {
    totalPages: Number(summaryRow.total_pages ?? 0),
    textCount: Number(summaryRow.text_count ?? 0),
    tableCount: Number(summaryRow.table_count ?? 0),
    pictureCount: Number(summaryRow.picture_count ?? 0),
    sections,
  };
}

interface CompactBlockRow {
  readonly page_no: number | bigint;
  readonly ord_kind: number | bigint;
  readonly ord_index: number | bigint;
  readonly label: string;
  readonly ref: string;
  readonly text: string;
}

/**
 * Project a coordinate-free compact reading text stream directly from SQLite JSONB.
 * Preserves page numbers, Docling self_refs, labels, text paragraphs, and table cell text
 * while dropping verbose bbox/charspan/geometry metadata so 500-page textbooks stay ~1–3 MiB.
 */
export async function projectCompactReadingText(
  db: Connection,
  runId: string,
  pageRange?: { readonly startPage: number; readonly endPage: number } | null,
): Promise<DoclingCompactTextProjection> {
  if (pageRange !== undefined && pageRange !== null) {
    validatePageBounds(pageRange.startPage, pageRange.endPage);
  }
  const startNo = pageRange ? pageRange.startPage + 1 : null;
  const endNo = pageRange ? pageRange.endPage + 1 : null;

  let totalPages = 0;
  let rows: CompactBlockRow[];
  try {
    const countRow = await db.get<{ total_pages: number | bigint }>(
      `with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id = ?1)
       select ${TOTAL_PAGES_SQL} as total_pages from doc`,
      [runId],
    );
    if (!countRow) throw new DoclingError('ParseRunNotFound');
    totalPages = Number(countRow.total_pages ?? 0);

    rows = await db.all<CompactBlockRow>(
      `with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id = ?1),
       text_blocks as (
         select coalesce(
                  (select cast(json_extract(prov.value, '$.page_no') as integer)
                   from json_each(case when json_type(item.value, '$.prov') = 'array' then json_extract(item.value, '$.prov') else '[]' end) prov
                   where prov.type = 'object' and json_type(prov.value, '$.page_no') = 'integer'
                   limit 1),
                  0
                ) as page_no,
                0 as ord_kind,
                cast(item.key as integer) as ord_index,
                coalesce(json_extract(item.value, '$.label'), 'text') as label,
                case when json_type(item.value, '$.self_ref') = 'text'
                     then json_extract(item.value, '$.self_ref')
                     else '#/texts/' || item.key end as ref,
                coalesce(
                  case when json_type(item.value, '$.text') = 'text' and length(trim(json_extract(item.value, '$.text'))) > 0
                       then json_extract(item.value, '$.text') end,
                  case when json_type(item.value, '$.orig') = 'text' and length(trim(json_extract(item.value, '$.orig'))) > 0
                       then json_extract(item.value, '$.orig') end,
                  ''
                ) as text
         from doc,
              json_each(case when json_type(doc.value, '$.texts') = 'array' then json_extract(doc.value, '$.texts') else '[]' end) item
         where item.type = 'object'
       ),
       table_blocks as (
         select coalesce(
                  (select cast(json_extract(prov.value, '$.page_no') as integer)
                   from json_each(case when json_type(item.value, '$.prov') = 'array' then json_extract(item.value, '$.prov') else '[]' end) prov
                   where prov.type = 'object' and json_type(prov.value, '$.page_no') = 'integer'
                   limit 1),
                  0
                ) as page_no,
                1 as ord_kind,
                cast(item.key as integer) as ord_index,
                coalesce(json_extract(item.value, '$.label'), 'table') as label,
                case when json_type(item.value, '$.self_ref') = 'text'
                     then json_extract(item.value, '$.self_ref')
                     else '#/tables/' || item.key end as ref,
                coalesce(
                  (select group_concat(json_extract(cell.value, '$.text'), ' | ')
                   from json_each(case when json_type(item.value, '$.data.table_cells') = 'array'
                                       then json_extract(item.value, '$.data.table_cells') else '[]' end) cell
                   where cell.type = 'object' and json_type(cell.value, '$.text') = 'text' and length(trim(json_extract(cell.value, '$.text'))) > 0),
                  case when json_type(item.value, '$.text') = 'text' and length(trim(json_extract(item.value, '$.text'))) > 0
                       then json_extract(item.value, '$.text') end,
                  case when json_type(item.value, '$.orig') = 'text' and length(trim(json_extract(item.value, '$.orig'))) > 0
                       then json_extract(item.value, '$.orig') end,
                  ''
                ) as text
         from doc,
              json_each(case when json_type(doc.value, '$.tables') = 'array' then json_extract(doc.value, '$.tables') else '[]' end) item
         where item.type = 'object'
       ),
       all_blocks as (
         select * from text_blocks
         union all
         select * from table_blocks
       )
       select page_no, ord_kind, ord_index, label, ref, text
       from all_blocks
       where length(trim(text)) > 0
         and (?2 is null or (page_no >= ?2 and page_no <= ?3))
       order by page_no asc, ord_kind asc, ord_index asc`,
      [runId, startNo, endNo],
    );
  } catch (cause) {
    if (cause instanceof DoclingError) throw cause;
    wrapSqlError(runId, cause);
  }

  const lines: string[] = [];
  const rangeStart1 = pageRange != null ? Math.max(1, pageRange.startPage + 1) : null;
  const rangeEnd1 =
    pageRange != null
      ? (totalPages > 0 ? Math.min(pageRange.endPage + 1, totalPages) : pageRange.endPage + 1)
      : null;
  const headerRange =
    rangeStart1 !== null && rangeEnd1 !== null
      ? `pages ${rangeStart1}-${rangeEnd1} of ${totalPages}`
      : `all ${totalPages} pages`;
  lines.push(`[Docling Compact Reading View · ${headerRange} · use view="outline" for TOC or startPage/endPage for exact page JSON/structured evidence]`);

  const emitBlankPagePlaceholder = (blankPageNo: number) => {
    lines.push('');
    lines.push(`=== Page ${blankPageNo} ===`);
    lines.push('[No extractable text/table blocks on this page (blank verso or graphic-only page in Docling parse)]');
  };

  let currentPage = -1;
  let nextExpectedPage = rangeStart1;
  let matchedItems = 0;
  for (const row of rows) {
    const text = String(row.text ?? '').replace(/\s+/gu, ' ').trim();
    if (!text) continue;
    matchedItems++;
    const pageNo = Number(row.page_no ?? 0);
    if (pageNo !== currentPage) {
      if (nextExpectedPage !== null && rangeEnd1 !== null && pageNo >= nextExpectedPage) {
        while (nextExpectedPage < pageNo && nextExpectedPage <= rangeEnd1) {
          emitBlankPagePlaceholder(nextExpectedPage);
          nextExpectedPage++;
        }
        if (pageNo === nextExpectedPage) {
          nextExpectedPage = pageNo + 1;
        }
      }
      currentPage = pageNo;
      lines.push('');
      lines.push(pageNo > 0 ? `=== Page ${pageNo} ===` : '=== Unpaged ===');
    }
    const label = String(row.label ?? 'text');
    const ref = String(row.ref ?? '');
    if (label === 'section_header' || label === 'title') {
      lines.push(`## ${text} (${ref})`);
    } else if (label === 'table') {
      lines.push(`[table ${ref}] ${text}`);
    } else if (label === 'caption' || label === 'footnote' || label === 'formula') {
      lines.push(`[${label} ${ref}] ${text}`);
    } else {
      lines.push(`${text} (${ref})`);
    }
  }
  if (nextExpectedPage !== null && rangeEnd1 !== null) {
    while (nextExpectedPage <= rangeEnd1) {
      emitBlankPagePlaceholder(nextExpectedPage);
      nextExpectedPage++;
    }
  }

  return {
    text: lines.join('\n'),
    totalPages,
    matchedItems,
  };
}
