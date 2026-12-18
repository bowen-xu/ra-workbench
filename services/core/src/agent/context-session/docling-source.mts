// Original context_session/docling_source.rs: exact PDF-version Docling JSON, never text-index fallback.
import { isJsonObject, rustTrim } from '@research-assistant/agent-core/primitives';
import type { ContextText } from '@research-assistant/agent-core/submission';
import { decodeJsonValue, encodeCanonicalJsonValue, encodePrettyJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { projectCompactReadingText, projectOutline, projectPageRange, stripInlineImageUris } from '../../docling/projection.mts';
import type { Connection } from '../../storage/connection.mts';
import { Error } from './error.mts';
import { descriptorKey, type DescriptorAnswers } from './descriptor-questions.mts';

const DOCLING_READ_BUDGET_BYTES = 8 * 1024 * 1024;

export interface DoclingSourceOptions {
  /** 0-based inclusive page range requested by tool arguments. */
  readonly pageRange?: { readonly startPage: number; readonly endPage: number } | null;
  readonly view?: 'raw' | 'outline' | 'text';
}

export async function sourceDocument(
  db: Connection,
  id: string,
  attachment: string | null,
  page: number | null,
  descriptors?: DescriptorAnswers,
  kind?: string,
  options?: DoclingSourceOptions,
): Promise<ContextText[]> {
  if (rustTrim(id) === '' || Buffer.byteLength(id) > 1024) {
    throw new Error('InvalidInput');
  }
  const requestedRange = options?.pageRange ?? null;
  const view = options?.view ?? 'raw';
  if (requestedRange !== null) {
    if (!Number.isSafeInteger(requestedRange.startPage) || !Number.isSafeInteger(requestedRange.endPage)
      || requestedRange.startPage < 0 || requestedRange.endPage < requestedRange.startPage) {
      throw new Error('InvalidInput');
    }
    if (page !== null && (requestedRange.startPage !== page || requestedRange.endPage !== page)) {
      throw new Error('InvalidInput');
    }
  }
  let attachmentId: string;
  let title: string;
  let contentSha256: string;
  const key = kind === undefined ? undefined : descriptorKey(kind, id, attachment);
  if (key === undefined || !descriptors?.has(key)) {
    throw new Error('SourceUnavailable');
  }
  const observed = descriptors.get(key);
  if (observed instanceof Error)
    throw observed;
  if (observed == null)
    throw new Error('SourceUnavailable');
  attachmentId = observed.memberId;
  title = observed.title;
  contentSha256 = observed.contentSha256;
  let run;
  try {
    run = await db.get(
      "select id,parse_status,length(cast(json_content as blob)) as json_bytes from docling_parse_runs where item_id=?1 and attachment_id=?2 and content_sha256=?3 and parse_status in ('success','partial_success') and json_content is not null order by finished_at desc,id desc limit 1",
      [id, attachmentId, contentSha256],
    );
  } catch {
    throw new Error('Unavailable');
  }
  if (run === undefined)
    throw new Error('SourceNotParsed');
  const parseRunId = run.id, parseStatus = run.parse_status;
  if (typeof parseRunId !== 'string' || typeof parseStatus !== 'string') {
    throw new Error('Unavailable');
  }
  const jsonBytes = typeof run.json_bytes === 'bigint' ? Number(run.json_bytes) : typeof run.json_bytes === 'number' ? run.json_bytes : -1;
  if (jsonBytes < 0)
    throw new Error('Unavailable');

  const sourceKind = kind ?? 'source';
  const buildContext = (
    text: string,
    contentKind: 'doclingJson' | 'doclingCompactText' | 'doclingOutline',
    extraAnchor: Record<string, JsonValue> = {},
    idSuffix = '',
  ): ContextText[] => [{
    sourceId: `${sourceKind}:${attachmentId}:docling:${parseRunId}` + (page === null ? '' : `:page:${page}`) + idSuffix,
    kind: sourceKind,
    resourceId: id,
    revision: `docling:${parseRunId}`,
    anchor: Buffer.from(encodeCanonicalJsonValue({
      attachmentId,
      title,
      content: contentKind,
      parseRunId,
      parseStatus,
      pageIndex: page,
      ...extraAnchor,
    })).toString(),
    text,
  }];

  if (view === 'outline') {
    let outline;
    try {
      outline = await projectOutline(db, parseRunId);
    } catch {
      throw new Error('SourceUnavailable');
    }
    const scopedSections = page === null
      ? outline.sections
      : outline.sections.filter(section => section.page === page + 1);
    const payload: JsonValue = {
      title,
      attachmentId,
      totalPages: BigInt(outline.totalPages),
      textCount: BigInt(outline.textCount),
      tableCount: BigInt(outline.tableCount),
      pictureCount: BigInt(outline.pictureCount),
      ...(page !== null ? { authorizedPage: BigInt(page + 1) } : {}),
      sections: scopedSections.map(section =>
        `p. ${section.page}${section.label === 'title' ? ' [title]' : ''} | ${section.text}`,
      ),
      usageHint: 'Use research_read_source with startPage and endPage (1-based inclusive, e.g. 10–25 pages) for view="text" (clean page-tagged prose/tables) or view="structured" (normalized evidence items), or use research_search_sources with short literal keywords.',
    };
    const text = Buffer.from(encodePrettyJsonValue(payload, { sortKeys: true })).toString();
    if (Buffer.byteLength(text) > DOCLING_READ_BUDGET_BYTES) {
      throw new Error('Budget');
    }
    return buildContext(text, 'doclingOutline', { totalPages: BigInt(outline.totalPages) }, ':outline');
  }

  const effectiveRange = page !== null
    ? { startPage: page, endPage: page }
    : requestedRange;

  if (view === 'text') {
    let compact;
    try {
      compact = await projectCompactReadingText(db, parseRunId, effectiveRange);
    } catch {
      throw new Error('SourceUnavailable');
    }
    if (effectiveRange !== null && compact.totalPages > 0 && effectiveRange.startPage >= compact.totalPages) {
      throw new Error('InvalidInput');
    }
    if (Buffer.byteLength(compact.text) > DOCLING_READ_BUDGET_BYTES) {
      throw new Error('Budget');
    }
    const extraAnchor: Record<string, JsonValue> = effectiveRange !== null
      ? {
          totalPages: BigInt(compact.totalPages),
          startPage: BigInt(effectiveRange.startPage + 1),
          endPage: BigInt(effectiveRange.endPage + 1),
        }
      : { totalPages: BigInt(compact.totalPages) };
    const idSuffix = effectiveRange !== null
      ? `:text:pages:${effectiveRange.startPage + 1}-${effectiveRange.endPage + 1}`
      : ':text';
    return buildContext(compact.text, 'doclingCompactText', extraAnchor, idSuffix);
  }

  // Scoped page or page range: always project inside SQLite JSONB so large (>8 MiB) parses never fail on full-doc size.
  if (effectiveRange !== null) {
    let projected;
    try {
      projected = await projectPageRange(db, parseRunId, effectiveRange.startPage, effectiveRange.endPage);
    } catch {
      throw new Error('SourceUnavailable');
    }
    if (page !== null && requestedRange === null) {
      // Preserve existing single-page authorization contract (texts/tables/pictures).
      const scoped: Record<string, JsonValue> = {};
      let count = 0;
      for (const collection of ['texts', 'tables', 'pictures']) {
        const values = isJsonObject(projected.document) ? projected.document[collection] : null;
        const selected: JsonValue[] = Array.isArray(values) ? values : [];
        scoped[collection] = selected;
        count += selected.length;
      }
      if (count === 0)
        throw new Error('SourceUnavailable');
      let text: string;
      try {
        text = Buffer.from(encodePrettyJsonValue(scoped, { sortKeys: true })).toString();
      } catch {
        throw new Error('Unavailable');
      }
      if (Buffer.byteLength(text) <= DOCLING_READ_BUDGET_BYTES) {
        return buildContext(text, 'doclingJson', { totalPages: BigInt(projected.totalPages) });
      }
    } else {
      if (projected.totalPages > 0 && effectiveRange.startPage >= projected.totalPages) {
        throw new Error('InvalidInput');
      }
      if (Buffer.byteLength(projected.projectedJson) <= DOCLING_READ_BUDGET_BYTES) {
        let text: string | null = null;
        try {
          const pretty = Buffer.from(encodePrettyJsonValue(projected.document, { sortKeys: true })).toString();
          if (Buffer.byteLength(pretty) <= DOCLING_READ_BUDGET_BYTES) text = pretty;
        } catch {
          text = null;
        }
        if (text !== null) {
          return buildContext(
            text,
            'doclingJson',
            {
              totalPages: BigInt(projected.totalPages),
              startPage: BigInt(effectiveRange.startPage + 1),
              endPage: BigInt(effectiveRange.endPage + 1),
            },
            `:pages:${effectiveRange.startPage + 1}-${effectiveRange.endPage + 1}`,
          );
        }
      }
    }
    // Requested page range exceeded 8 MiB in pretty JSON: fall back to coordinate-free compact reading text for that range.
    let compact;
    try {
      compact = await projectCompactReadingText(db, parseRunId, effectiveRange);
    } catch {
      throw new Error('SourceUnavailable');
    }
    if (Buffer.byteLength(compact.text) > DOCLING_READ_BUDGET_BYTES) {
      throw new Error('Budget');
    }
    return buildContext(
      compact.text,
      'doclingCompactText',
      {
        totalPages: BigInt(compact.totalPages),
        startPage: BigInt(effectiveRange.startPage + 1),
        endPage: BigInt(effectiveRange.endPage + 1),
      },
      `:pages:${effectiveRange.startPage + 1}-${effectiveRange.endPage + 1}`,
    );
  }

  // Whole-document read: preserve exact pretty Docling JSON when within 8 MiB; automatically switch to compact reading text for large PDFs.
  if (jsonBytes <= DOCLING_READ_BUDGET_BYTES) {
    let bodyRow;
    try {
      bodyRow = await db.get('select json_content from docling_parse_runs where id=?1', [parseRunId]);
    } catch {
      throw new Error('Unavailable');
    }
    if (typeof bodyRow?.json_content !== 'string')
      throw new Error('Unavailable');
    let document;
    try {
      document = stripInlineImageUris(decodeJsonValue(Buffer.from(bodyRow.json_content)));
    } catch {
      throw new Error('SourceUnavailable');
    }
    let text: string;
    try {
      text = Buffer.from(encodePrettyJsonValue(document, { sortKeys: true })).toString();
    } catch {
      throw new Error('Unavailable');
    }
    if (Buffer.byteLength(text) <= DOCLING_READ_BUDGET_BYTES) {
      return buildContext(text, 'doclingJson');
    }
  }

  let compact;
  try {
    compact = await projectCompactReadingText(db, parseRunId);
  } catch {
    throw new Error('SourceUnavailable');
  }
  if (Buffer.byteLength(compact.text) > DOCLING_READ_BUDGET_BYTES) {
    throw new Error('Budget');
  }
  return buildContext(compact.text, 'doclingCompactText', { totalPages: BigInt(compact.totalPages) });
}
