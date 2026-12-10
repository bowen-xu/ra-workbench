// Original catalog test sources for context lookup.
import assert from 'node:assert/strict';
import {ContextCatalogSource, ContextCatalogError, type ContextCatalogEntries} from '../../../../src/agent/context-catalog.mts';
import {rows, type Connection} from './fixture.mts';
import {SQL} from './catalog-test-source-resources.mts';

async function pairs(db: Connection, sql: string, key: string): Promise<ContextCatalogEntries> {
  return (await rows(db, sql, [key])).map(row => {
    const [a, b] = row;
    assert.ok(typeof a === 'string');
    assert.ok(typeof b === 'string');
    return [a, b] as const;
  });
}
export function catalog(): ContextCatalogSource {
  return new ContextCatalogSource((db, query) => papers(db, SQL['context-catalog-papers.v1.sql'], query), (db, paper) => papers(db, SQL['context-catalog-pdf-attachments.v1.sql'], paper), null);
}
export function manuscriptCatalog(): ContextCatalogSource {
  return new ContextCatalogSource(
    (db, query) => papers(db, SQL['context-catalog-papers.v1.sql'], query),
    (db, paper) => papers(db, SQL['context-catalog-pdf-attachments.v1.sql'], paper),
    async (db, query) => (await db.all("select m.id,m.title from manuscripts m where m.status='active' and (instr(lower(m.title),lower(?1))>0 or exists(select 1 from manuscript_files f where f.manuscript_id=m.id and instr(lower(f.relative_path),lower(?1))>0)) order by m.updated_at desc,m.id limit 60", [query])).map(row => [String(row.id), String(row.title)] as const),
  );
}
async function papers(db: Connection, sql: string, key: string): Promise<ContextCatalogEntries> {
  try {return await pairs(db, sql, key);} catch {throw new ContextCatalogError();}
}
