/** Page-local projection; never hydrates the raw response audit payload. */
import type { Connection } from '../storage/connection.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import { DoclingError } from './error.mts';
import type { DoclingPageOverlay, JsonValue } from './model.mts';
import { ITEM_COLLECTIONS, buildDocumentOverlay } from './overlay.mts';

export async function readPage(db: Connection, attachmentId: string, pageIndex: number, requestedRun?: string | null): Promise<DoclingPageOverlay> {
  try {
    await db.exec('begin deferred');
    const requested = requestedRun?.trim() ? requestedRun : null;
    const row = requested
      ? await db.get<{ id: string; attachment_id: string; has_document: number }>('select id,attachment_id,json_content is not null as has_document from docling_parse_runs where id=?1', [requested])
      : await db.get<{ id: string; attachment_id: string; has_document: number }>(`select id,attachment_id,json_content is not null as has_document from docling_parse_runs
        where attachment_id=?1 and parse_status in ('success','partial_success') and json_content is not null
        order by created_at desc,finished_at desc limit 1`, [attachmentId]);
    if (!row) throw new DoclingError('ParseRunNotFound');
    if (row.attachment_id !== attachmentId) throw new DoclingError('Attachment', 'Docling 解析记录不属于当前附件');
    if (!row.has_document) throw new DoclingError('InvalidResponse', 'Docling 解析记录没有 json_content');
    const document = await pageDocument(db, row.id, pageIndex);
    const overlay = buildDocumentOverlay(row.id, attachmentId, pageIndex, document);
    await db.exec('commit'); return overlay;
  } catch (cause) {
    try { await db.exec('rollback'); }
    catch (rollbackCause) { throw new DoclingError('Database', `Docling overlay rollback failed: ${String(rollbackCause)}`, { cause: new AggregateError([cause, rollbackCause]) }); }
    if (cause instanceof DoclingError) throw cause;
    throw new DoclingError('Database', String(cause), { cause });
  }
}
export async function pageDocument(db: Connection, runId: string, pageIndex: number): Promise<JsonValue> {
  // Fixed collection identifiers only. MATERIALIZED JSONB parses once in SQL,
  // and only the bounded page projection crosses into Node.
  const fields = ["'pages',json((select json_group_array(json(p.value)) from doc,json_each(doc.value,'$.pages') p where p.type='object' and json_type(case when p.type='object' then p.value else '{}' end,'$.page_no')='integer' and json_extract(case when p.type='object' then p.value else '{}' end,'$.page_no')=?2))"];
  for (const [collection] of ITEM_COLLECTIONS) {
    fields.push(`'${collection}',json((select json_group_array(json(case when json_type(obj,'$.self_ref')='text' then obj else json_set(obj,'$.self_ref','#/${collection}/'||original_index) end))
      from (select item.key as original_index,case when item.type='object' then item.value else '{}' end as obj
        from doc,json_each(case when json_type(doc.value,'$.${collection}')='array' then json_extract(doc.value,'$.${collection}') else '[]' end) item)
      where exists(select 1 from json_each(case when json_type(obj,'$.prov')='array' then json_extract(obj,'$.prov') else '[]' end) prov
        where prov.type='object' and json_type(case when prov.type='object' then prov.value else '{}' end,'$.page_no')='integer'
        and json_extract(case when prov.type='object' then prov.value else '{}' end,'$.page_no')=?2)))`);
  }
  let projected: string;
  try {
    const row = await db.get<{ projected: string }>(`with doc as materialized(select jsonb(json_content) as value from docling_parse_runs where id=?1)
      select json_object(${fields.join(',')}) as projected from doc`, [runId, pageIndex + 1]);
    if (!row) throw new Error('Query returned no rows');
    projected = row.projected;
  } catch (cause) {
    if (String(cause).includes('malformed JSON')) throw new DoclingError('InvalidResponse', `docling_overlay_invalid_json：run=${runId}；${String(cause)}`, { cause });
    throw new DoclingError('Database', String(cause), { cause });
  }
  try { return decodeJsonValue(Buffer.from(projected, 'utf8')); }
  catch (cause) { throw new DoclingError('InvalidResponse', String(cause), { cause }); }
}
