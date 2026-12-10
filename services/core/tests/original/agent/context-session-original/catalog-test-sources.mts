// Catalog test source for manuscript directory lookup.
import {ContextCatalogSource} from '../../../../src/agent/context-catalog.mts';

export function manuscriptCatalog(): ContextCatalogSource {
  return new ContextCatalogSource(
    async (db, query) => (await db.all("select m.id,m.title from manuscripts m where m.status='active' and (instr(lower(m.title),lower(?1))>0 or exists(select 1 from manuscript_files f where f.manuscript_id=m.id and instr(lower(f.relative_path),lower(?1))>0)) order by m.updated_at desc,m.id limit 60", [query])).map(row => [String(row.id), String(row.title)] as const),
  );
}
