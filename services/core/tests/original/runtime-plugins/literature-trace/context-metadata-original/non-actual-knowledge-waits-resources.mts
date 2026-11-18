/** Exact original knowledge wait SQL (relations/evolution/identity/foundations). */
export const SQL = {
  "manual_relation_waits.rs": [
    "insert into note_pages(id,title,position,status,is_favorite,revision,schema_version,created_at,updated_at) values('relation-note','Relation note',0,'active',0,0,1,'now','now');",
    "select count(*) from relation_assertions",
    "update note_pages set title='Changed during wait' where id='relation-note'"
  ],
  "concept_evolution_waits.rs": [
    "select (select count(*) from concept_algorithm_runs),(select count(*) from concept_evolution_results),coalesce((select status from concept_algorithm_runs order by id limit 1),'none')",
    "update concepts set label='Changed Ω' where id='concept-shared'",
    "pragma foreign_keys=off;",
    "pragma foreign_keys=on;"
  ],
  "concept_identity_waits.rs": [
    "insert into concepts(id,label,explanation,created_at,updated_at) values('identity-survivor','Survivor','','now','now'),('identity-source','Source','','now','now'),('identity-third','Third','','now','now');\n    insert into terms(id,text,normalized_text,language,created_at,updated_at) values('survivor-term','Survivor','survivor','en','now','now'),('source-term','Source','source','en','now','now');\n    insert into concept_terms(concept_id,term_id,relation_kind,created_at) values('identity-survivor','survivor-term','preferred','now'),('identity-source','source-term','preferred','now');",
    "insert into concept_identity_events(id,operation,survivor_concept_id,source_concept_ids_json,snapshot_json,created_at) values('identity-merge','merge','identity-survivor','[\"identity-source\"]',?1,'now')",
    "insert into concept_identity_mappings(source_concept_id,canonical_concept_id,merge_event_id,created_at) values('identity-source','identity-survivor','identity-merge','now')",
    "select (select count(*) from concept_identity_events),(select count(*) from concept_identity_mappings),(select count(*) from research_object_revisions)",
    "update concepts set label='Changed' where id='identity-source'"
  ],
  "shared_foundations_waits.rs": [
    "select (select count(*) from concept_algorithm_runs),(select count(*) from paper_foundation_similarity_results),coalesce((select status from concept_algorithm_runs order by id limit 1),'none')",
    "update concepts set label='Changed Ω' where id='concept-shared'"
  ]
} as const;
