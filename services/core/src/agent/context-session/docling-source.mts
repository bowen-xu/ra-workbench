// Original context_session/docling_source.rs: exact PDF-version Docling JSON, never text-index fallback.
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {decodeJsonValue, encodeCanonicalJsonValue, encodePrettyJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';
import {Error} from './index.mts';
export async function paper(db: Connection, id: string, attachment: string | null, page: number | null): Promise<ContextText[]> {
  if (rustTrim(id) === '' || Buffer.byteLength(id) > 1024) throw new Error('InvalidInput'); let file; try {file = await db.get("select a.id,a.content_sha256,i.title from attachments a join bibliographic_items i on i.id=a.item_id where i.id=?1 and i.trashed_at is null and a.attachment_kind='pdf' and (?2 is null or a.id=?2) order by a.created_at,a.id limit 1", [id, attachment]);} catch {throw new Error('Unavailable');} if (file === undefined) throw new Error('SourceUnavailable');
  let run; try {run = await db.get("select id,parse_status,json_content from docling_parse_runs where item_id=?1 and attachment_id=?2 and content_sha256=?3 and parse_status in ('success','partial_success') and json_content is not null order by finished_at desc,id desc limit 1", [id, file.id, file.content_sha256]);} catch {throw new Error('Unavailable');} if (run === undefined) throw new Error('PaperNotParsed'); if (typeof run.json_content !== 'string') throw new Error('Unavailable'); if (Buffer.byteLength(run.json_content) > 8 * 1024 * 1024) throw new Error('Budget'); let document;
  try {document = decodeJsonValue(Buffer.from(run.json_content));} catch {throw new Error('SourceUnavailable');}
  if (page !== null) {const scoped = {}; for (const kind of ['texts', 'tables', 'pictures']) scoped[kind] = Array.isArray(document?.[kind]) ? document[kind].filter(item => Array.isArray(item?.prov) && item.prov.some(position => typeof position?.page_no === 'bigint' && position.page_no === BigInt(page) + 1n)) : []; if (['texts', 'tables', 'pictures'].every(kind => scoped[kind].length === 0)) throw new Error('SourceUnavailable'); document = scoped;}
  let text; try {text = Buffer.from(encodePrettyJsonValue(document, {sortKeys: true})).toString();} catch {throw new Error('Unavailable');}
  return [{source_id: `paper:${file.id}:docling:${run.id}` + (page === null ? '' : `:page:${page}`), kind: 'paper', resource_id: id, revision: `docling:${run.id}`, anchor: Buffer.from(encodeCanonicalJsonValue({attachmentId: file.id, title: file.title, content: 'doclingJson', parseRunId: run.id, parseStatus: run.parse_status, pageIndex: page})).toString(), text}];
}
