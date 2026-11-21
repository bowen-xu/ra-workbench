import {record} from '../model-contracts-original/fixture.mts';
/** Complete original catalog_tests/test_sources.rs pairs/catalog/papers/metadata bodies. */
import assert from 'node:assert/strict';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ContextCatalogSource, ContextCatalogError, type ContextCatalogEntries} from '../../../../src/agent/context-catalog.mts';
import {PaperMetadataError} from '../../../../src/agent/paper-metadata.mts';
import {rows, values, type Connection} from './fixture.mts';
import {SQL} from './catalog-test-source-resources.mts';
async function pairs(db: Connection, sql: string, key: string): Promise<ContextCatalogEntries> {return (await rows(db, sql, [key])).map(row => {const [a, b] = row; assert.ok(typeof a==='string');assert.ok(typeof b==='string'); return [a, b] as const;});}
export function catalog(): ContextCatalogSource {return new ContextCatalogSource((db, query) => papers(db, SQL['context-catalog-papers.v1.sql'], query), (db, paper) => papers(db, SQL['context-catalog-pdf-attachments.v1.sql'], paper), null);}
async function papers(db: Connection, sql: string, key: string): Promise<ContextCatalogEntries> {try {return await pairs(db, sql, key);} catch {throw new ContextCatalogError();}}
export async function metadata(db: Connection, paper: string): Promise<string> {
  let header: unknown; try {[header] = await values(db, SQL['context-metadata-header.v1.sql'], [paper]); assert.ok(typeof header==='string');} catch {throw new PaperMetadataError('SourceUnavailable');}
  let base; try {if(typeof header!=='string')throw new PaperMetadataError('Unavailable');base = decodeJsonValue(Buffer.from(header)); assert.ok(base !== null && typeof base === 'object' && !Array.isArray(base));} catch {throw new PaperMetadataError('Unavailable');}
  let creators, identifiers; try {creators = await pairs(db, SQL['context-metadata-creators.v1.sql'], paper);} catch {throw new PaperMetadataError('Unavailable');} try {identifiers = await pairs(db, SQL['context-metadata-identifiers.v1.sql'], paper);} catch {throw new PaperMetadataError('Unavailable');}
  record(base).creators = creators; record(base).identifiers = identifiers; return Buffer.from(encodeCanonicalJsonValue(base)).toString();
}
