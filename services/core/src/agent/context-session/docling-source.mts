// Original context_session/docling_source.rs: exact PDF-version Docling JSON, never text-index fallback.
import { isJsonObject, rustTrim } from '@research-assistant/agent-core/primitives';
import type { ContextText } from '@research-assistant/agent-core/submission';
import { decodeJsonValue, encodeCanonicalJsonValue, encodePrettyJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../../storage/connection.mts';
import { Error } from './error.mts';
import { descriptorKey, type DescriptorAnswers } from './descriptor-questions.mts';

export async function sourceDocument(db: Connection, id: string, attachment: string | null, page: number | null, descriptors?: DescriptorAnswers, kind?: string): Promise<ContextText[]> {
  if (rustTrim(id) === '' || Buffer.byteLength(id) > 1024) {
    throw new Error('InvalidInput');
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
    run = await db.get("select id,parse_status,json_content from docling_parse_runs where item_id=?1 and attachment_id=?2 and content_sha256=?3 and parse_status in ('success','partial_success') and json_content is not null order by finished_at desc,id desc limit 1", [id, attachmentId, contentSha256]);
  } catch {
    throw new Error('Unavailable');
  }
  if (run === undefined)
    throw new Error('SourceNotParsed');
  const parseRunId = run.id, parseStatus = run.parse_status;
  if (typeof parseRunId !== 'string' || typeof parseStatus !== 'string') {
    throw new Error('Unavailable');
  }
  if (typeof run.json_content !== 'string')
    throw new Error('Unavailable');
  if (Buffer.byteLength(run.json_content) > 8 * 1024 * 1024) {
    throw new Error('Budget');
  }
  let document;
  try {
    document = decodeJsonValue(Buffer.from(run.json_content));
  } catch {
    throw new Error('SourceUnavailable');
  }
  if (page !== null) {
    const scoped: Record<string, JsonValue> = {};
    let count = 0;
    for (const kind of ['texts', 'tables', 'pictures']) {
      const values = isJsonObject(document) ? document[kind] : null;
      const selected: JsonValue[] = Array.isArray(values) ? values.filter((item: JsonValue) => isJsonObject(item) && Array.isArray(item.prov) && item.prov.some((position: JsonValue) => isJsonObject(position) && typeof position.page_no === 'bigint' && position.page_no === BigInt(page) + 1n)) : [];
      scoped[kind] = selected;
      count += selected.length;
    }
    if (count === 0)
      throw new Error('SourceUnavailable');
    document = scoped;
  }
  let text;
  try {
    text = Buffer.from(encodePrettyJsonValue(document, { sortKeys: true })).toString();
  } catch {
    throw new Error('Unavailable');
  }
  const sourceKind = kind ?? 'source';
  return [{
      sourceId: `${sourceKind}:${attachmentId}:docling:${parseRunId}` + (page === null ? '' : `:page:${page}`),
      kind: sourceKind,
      resourceId: id,
      revision: `docling:${parseRunId}`,
      anchor: Buffer.from(encodeCanonicalJsonValue({
        attachmentId,
        title,
        content: 'doclingJson',
        parseRunId,
        parseStatus,
        pageIndex: page,
      })).toString(),
      text,
    }];
}
