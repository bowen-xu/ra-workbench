import {record} from '../model-contracts-original/fixture.mts';
/** Complete original catalog_tests/test_sources.rs pairs/catalog/papers/metadata bodies. */
import assert from 'node:assert/strict';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ContextCatalogSource, ContextCatalogError, type ContextCatalogEntries} from '../../../../src/agent/context-catalog.mts';
import {PaperMetadataError} from '../../../../src/agent/paper-metadata.mts';
import {PaperPortraitError} from '../../../../src/agent/paper-portrait.mts';
import {rows, values, type Connection} from './fixture.mts';
import {SQL} from './catalog-test-source-resources.mts';
async function pairs(db: Connection, sql: string, key: string): Promise<ContextCatalogEntries> {return (await rows(db, sql, [key])).map(row => {const [a, b] = row; assert.ok(typeof a==='string');assert.ok(typeof b==='string'); return [a, b] as const;});}
export function catalog(): ContextCatalogSource {return new ContextCatalogSource((db, query) => papers(db, SQL['context-catalog-papers.v1.sql'], query), (db, paper) => papers(db, SQL['context-catalog-pdf-attachments.v1.sql'], paper), null);}
export function manuscriptCatalog(): ContextCatalogSource {return new ContextCatalogSource((db, query) => papers(db, SQL['context-catalog-papers.v1.sql'], query), (db, paper) => papers(db, SQL['context-catalog-pdf-attachments.v1.sql'], paper), async (db, query) => (await db.all("select m.id,m.title from manuscripts m where m.status='active' and (instr(lower(m.title),lower(?1))>0 or exists(select 1 from manuscript_files f where f.manuscript_id=m.id and instr(lower(f.relative_path),lower(?1))>0)) order by m.updated_at desc,m.id limit 60", [query])).map(row => [String(row.id), String(row.title)] as const));}
async function papers(db: Connection, sql: string, key: string): Promise<ContextCatalogEntries> {try {return await pairs(db, sql, key);} catch {throw new ContextCatalogError();}}
export async function metadata(db: Connection, paper: string): Promise<string> {
  let header: unknown; try {[header] = await values(db, SQL['context-metadata-header.v1.sql'], [paper]); assert.ok(typeof header==='string');} catch {throw new PaperMetadataError('SourceUnavailable');}
  let base; try {if(typeof header!=='string')throw new PaperMetadataError('Unavailable');base = decodeJsonValue(Buffer.from(header)); assert.ok(base !== null && typeof base === 'object' && !Array.isArray(base));} catch {throw new PaperMetadataError('Unavailable');}
  let creators, identifiers; try {creators = await pairs(db, SQL['context-metadata-creators.v1.sql'], paper);} catch {throw new PaperMetadataError('Unavailable');} try {identifiers = await pairs(db, SQL['context-metadata-identifiers.v1.sql'], paper);} catch {throw new PaperMetadataError('Unavailable');}
  record(base).creators = creators; record(base).identifiers = identifiers; return Buffer.from(encodeCanonicalJsonValue(base)).toString();
}
export async function portrait(db: Connection, paper: string): Promise<string> {
  let rows: readonly Record<string, unknown>[];
  try {rows = await db.all("select c.id,c.current_revision,c.candidate_kind,r.payload_json,c.review_state,c.evidence_bundle_id from ai_candidates c join ai_candidate_revisions r on r.candidate_id=c.id and r.revision=c.current_revision where c.candidate_kind='paper_portrait_v1' and exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id=?1) and not exists(select 1 from ai_evidence_items e where e.bundle_id=c.evidence_bundle_id and e.paper_id!=?1) order by c.created_at asc,c.id asc", [paper]);}
  catch (cause) {if (typeof cause === 'object' && cause !== null && 'code' in cause && cause.code === 'SQLITE_AUTH') throw new PaperPortraitError('Unavailable'); throw new PaperPortraitError('SourceUnavailable');}
  const portraits: {readonly reviewState: string; readonly payload: import('@research-assistant/workbench-backend-sdk/json-wire').JsonValue}[] = [];
  try {
    const typed = rows.map(row => {if (typeof row.payload_json !== 'string' || typeof row.review_state !== 'string') throw new PaperPortraitError('Unavailable'); return [row.review_state, row.payload_json] as const;});
    for (const [reviewState, payload] of typed) try {portraits.push({reviewState, payload: decodeJsonValue(Buffer.from(payload))});} catch {throw new PaperPortraitError('SourceUnavailable');}
  } catch (cause) {if (cause instanceof PaperPortraitError) throw cause; throw new PaperPortraitError('SourceUnavailable');}
  return Buffer.from(encodeCanonicalJsonValue({portraits})).toString();
}
