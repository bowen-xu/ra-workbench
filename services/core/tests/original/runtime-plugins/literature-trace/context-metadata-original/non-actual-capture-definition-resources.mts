/** Exact original capture/definition wait SQL. */
export const SQL = {
  "concept_capture_waits.rs": [
    "select (select count(*) from terms)+(select count(*) from concepts)+(select count(*) from term_usages)+(select count(*) from definition_claims)+(select count(*) from research_object_revisions)",
    "update source_anchors set quote_exact='changed' where id='matrix-first-anchor'"
  ],
  "manual_definition_waits.rs": [
    "insert into concepts(id,label,explanation,created_at,updated_at) values('definition-concept','Definition concept','','now','now');",
    "select count(*) from definition_claims",
    "insert into concepts(id,label,explanation,created_at,updated_at) values('new-canonical','New canonical','','now','now');\n    insert into concept_identity_events(id,operation,survivor_concept_id,source_concept_ids_json,snapshot_json,created_at) values('merge','merge','new-canonical','[\"definition-concept\"]','{}','now');\n    insert into concept_identity_mappings(source_concept_id,canonical_concept_id,merge_event_id,created_at) values('definition-concept','new-canonical','merge','now');"
  ]
} as const;
