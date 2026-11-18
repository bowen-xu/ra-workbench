/** Exact fixed Native SQL bytes used by original catalog_tests/test_sources.rs. */
export const SQL = {
  "context-catalog-papers.v1.sql": "select id,title from bibliographic_items i where trashed_at is null and (instr(lower(title||' '||abstract_text),lower(?1))>0 or exists(select 1 from attachments a where a.item_id=i.id and instr(lower(a.display_name),lower(?1))>0)) order by updated_at desc,id limit 60",
  "context-catalog-pdf-attachments.v1.sql": "select id,display_name from attachments where item_id=?1 and attachment_kind='pdf' order by created_at,id",
  "context-metadata-header.v1.sql": "select json_object('title',title,'itemType',item_type,'abstract',abstract_text,'year',issued_year,'container',container_title,'volume',volume,'issue',issue,'pages',pages,'url',url,'language',language,'bibtexKey',bibtex_key) from bibliographic_items where id=?1 and trashed_at is null",
  "context-metadata-creators.v1.sql": "select c.family_name||' '||c.given_name||' '||c.literal_name,ic.role from item_creators ic join creators c on c.id=ic.creator_id where ic.item_id=?1 order by ic.position",
  "context-metadata-identifiers.v1.sql": "select kind,display_value from identifiers where item_id=?1 order by kind,id"
} as const;
