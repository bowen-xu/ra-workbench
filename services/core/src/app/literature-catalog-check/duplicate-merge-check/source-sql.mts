// Exact original SQL literals and fixed projection lists from the nine duplicate check sources, c54f796.
export const mergeFixture = [
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'synthetic-merge.pdf','application/pdf',0,'2026')",
  "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle',?2,'2026','2026')",
  "insert into literature_search(item_id,title) values(?1,?2)",
  "insert into attachments(id,item_id,content_sha256,display_name,created_at) values(?1,?2,?3,'Synthetic merge PDF','2026')",
  "insert into source_anchors(id,item_id,attachment_id,content_sha256,page_index,quote_exact,created_at) values(?1,?2,?3,?4,0,'Synthetic merge quote','2026')",
  "insert into reading_states(item_id,attachment_id,updated_at) values(?1,?2,'2026')",
  "insert into identifiers(id,item_id,kind,normalized_value,display_value) values(?1,?2,'doi',?3,?3)",
  "insert into research_projects(id,title,summary,created_at) values(?1,?1,'Synthetic merge scope','2026')",
  "insert into project_items(project_id,item_id,added_at) values(?1,?2,'2026')",
  "insert into tags(id,name) values(?1,?1)",
  "insert into item_tags(item_id,tag_id) values(?1,?2)",
  "insert into metadata_provenance(item_id,field_name,source_kind,updated_at) values(?1,'url','user','2026')",
  "insert into duplicate_candidates(id,left_item_id,right_item_id,reason,confidence,created_at) values(?1,?2,?3,'doi',0.75,'2026')",
  "insert into nal_statements(id,subject,predicate,origin) values(?1,?2,?2,'human')",
  "insert into nal_annotations(id,statement_id,note_page_id) values(?1,?2,?3)",
  "insert into reading_note_sources(block_id,page_id,note_type,color,current_anchor_id,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at)\n        values('merge-reading-source',?1,'annotation','#f4cf65',?2,?3,'Synthetic merge source',?4,'Synthetic merge PDF',?5,0,'[]','Synthetic merge quote','','',1,'2026','2026')",
  "update ai_provider_settings set enabled=1,region='cn-beijing',model_id='text-embedding-v4' where provider_id='qwen-embedding'",
  "create temp trigger merge_cli_dynamic_collection after update of archived_at on bibliographic_items\n        when new.id='merge-main-source' and old.archived_at is null and new.archived_at is not null\n        and not exists(select 1 from collections where id='merge-dynamic-collection') begin\n        insert into collections(id,name,description) values('merge-dynamic-collection','Dynamic merge source collection','Actual T1 collection description');\n        insert into collection_memberships(item_id,collection_id) values('merge-main-source','merge-dynamic-collection'); end;\n        create temp trigger merge_cli_term_metadata after insert on terms when new.text='Dynamic merge source collection' begin\n        update terms set revision=8,provenance_kind='ai_accepted_after_edit' where id=new.id; end;\n        create temp trigger merge_cli_concept_metadata after insert on concepts when new.label='Dynamic merge source collection' begin\n        update concepts set revision=7,provenance_kind='ai_accepted_after_edit' where id=new.id; end;"
] as const;
export const mergeReadback = [
  "select {columns} from {table} order by {order}",
  "select id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision,catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,catalog_source_key,catalog_source_down,catalog_updated_ms from note_page_catalog where id='duplicate-merge-core-note'",
  "select page_id,body_title from note_catalog_title_cache where page_id='duplicate-merge-core-note'",
  "select page_id,search_text,folded_text from note_catalog_metadata_text where page_id='duplicate-merge-core-note'",
  "select rowid,folded_text from note_catalog_metadata_search where rowid in (select rowid from note_catalog_metadata_text where page_id='duplicate-merge-core-note')",
  "select generation from note_page_catalog_state where id=1",
  "select generation from note_catalog_search_state where id=1",
  "select item_id from {table} where {column}=?1",
  "select paper_id_snapshot,(select source_label from note_page_catalog where id=?1),\n         (select search_text from note_catalog_metadata_text where page_id=?1)\n         from reading_note_sources where page_id=?1",
  "select title from bibliographic_items where id=?1",
  "select count(*) from research_object_revisions where object_kind='term' and revision=1 and json_extract(snapshot_json,'$.text')='Dynamic merge source collection' and json_extract(snapshot_json,'$.revision')=8 and json_extract(snapshot_json,'$.provenanceKind')='ai_accepted_after_edit'",
  "select count(*) from research_object_revisions where object_kind='concept' and revision=1 and json_extract(snapshot_json,'$.label')='Dynamic merge source collection' and json_extract(snapshot_json,'$.revision')=7 and json_extract(snapshot_json,'$.provenanceKind')='ai_accepted_after_edit'",
  "select r.id,r.rendered_text,r.input_sha256,r.subject_revision from semantic_representations r join concepts c on c.id=r.subject_id where c.label='Dynamic merge source collection' and r.representation_kind='concept_identity'",
  "select count(*) from embedding_outbox_jobs j join embedding_records e on e.id=j.embedding_record_id join semantic_representations r on r.id=e.representation_id join concepts c on c.id=r.subject_id where c.label='Dynamic merge source collection' and j.status='queued' and e.status='queued' and r.subject_revision=7",
  "select count(*) from collection_memberships where item_id='merge-main-survivor' and collection_id='merge-dynamic-collection'"
] as const;
export const reviewFixture = [
  "insert into bibliographic_items(id,item_type,title,created_at,updated_at,archived_at,trashed_at)\n         values('duplicate-left','journalArticle','Synthetic duplicate left','2026','2026',null,null),\n         ('duplicate-right','journalArticle','Synthetic duplicate right','2026','2026',null,null),\n         ('duplicate-archived','journalArticle','Synthetic archived endpoint','2026','2026','2026',null),\n         ('duplicate-trashed','journalArticle','Synthetic trashed endpoint','2026','2026',null,'2026');\n         insert into merge_operations(id,survivor_item_id,merged_item_id,snapshot_json,state,created_at)\n         values('history-active','duplicate-left','duplicate-right','{}','applied','2026-11-05T00:00:03Z'),\n         ('history-archived','duplicate-left','duplicate-archived','{}','applied','2026-11-05T00:00:04Z'),\n         ('history-trashed','duplicate-left','duplicate-trashed','{}','applied','2026-11-05T00:00:05Z'),\n         ('history-undone','duplicate-left','duplicate-right','{}','undone','2026-11-05T00:00:06Z');\n         create table synthetic_duplicate_review_effects(candidate_id text not null,kind text not null);\n         create trigger synthetic_duplicate_review_ignore before update of decision on duplicate_candidates\n         when old.id='candidate-ignore' begin\n           insert into synthetic_duplicate_review_effects values(old.id,'ignore');\n           select raise(ignore);\n         end;\n         create trigger synthetic_duplicate_review_fail before update of decision on duplicate_candidates\n         when old.id='candidate-fail' begin\n           insert into synthetic_duplicate_review_effects values(old.id,'fail');\n           select raise(fail,'private synthetic duplicate trigger text');\n         end;",
  "insert into duplicate_candidates(id,left_item_id,right_item_id,reason,confidence,decision,created_at)\n             values(?1,'duplicate-left',?2,'doi',?3,?4,'2026')",
  "insert into duplicate_candidates(id,left_item_id,right_item_id,reason,confidence,created_at)\n             values(?1,'duplicate-left','duplicate-right','doi',?2,'2026')",
  "update bibliographic_items set trashed_at=?1 where id='duplicate-trashed'"
] as const;
export const reviewReadback = [
  "select id,left_item_id,right_item_id,reason,confidence,decision,created_at,decided_at\n         from duplicate_candidates order by id",
  "select id,item_type,title,archived_at,trashed_at,created_at,updated_at from bibliographic_items where id like 'duplicate-%' order by id",
  "select id,survivor_item_id,merged_item_id,snapshot_json,state,created_at,undone_at from merge_operations order by id",
  "select rowid,candidate_id,kind from synthetic_duplicate_review_effects order by rowid",
  "select id,title,document_title,status,revision,schema_version,created_at,updated_at,trashed_at from note_pages where id='duplicate-review-core-note'",
  "select id,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,revision,status,created_at,updated_at from note_blocks where page_id='duplicate-review-core-note' order by id",
  "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='duplicate-review-core-note' order by page_revision",
  "select name,sql from sqlite_schema where type='trigger' and name in ('synthetic_duplicate_review_ignore','synthetic_duplicate_review_fail') order by name",
  "select decision,decided_at,(select count(*) from synthetic_duplicate_review_effects where candidate_id=?1)\n         from duplicate_candidates where id=?1"
] as const;
export const undoFixture = [
  "insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'synthetic-undo.pdf','application/pdf',0,'2026')",
  "insert into bibliographic_items(id,item_type,title,created_at,updated_at,archived_at) values(?1,'journalArticle',?2,'2026','2026',?3)",
  "insert into literature_search(item_id,title) values(?1,?2)",
  "insert into collections(id,name) values(?1,?2)",
  "insert into collection_memberships(item_id,collection_id) values(?1,?2)",
  "insert into collection_relations(id,source_id,target_id,type_id) values(?1,?2,?3,'related-field')",
  "insert into item_relation_assignments(item_id,relation_id) values(?1,?2)",
  "insert into nal_statements(id,subject,predicate,origin) values(?1,?2,?3,?4)",
  "insert into nal_annotations(id,statement_id,note_page_id) values(?1,?2,?3)",
  "insert into attachments(id,item_id,content_sha256,display_name,created_at) values(?1,?2,?3,'Synthetic undo PDF','2026')",
  "insert into source_anchors(id,item_id,attachment_id,content_sha256,page_index,quote_exact,created_at) values(?1,?2,?3,?4,0,'Synthetic undo quote','2026')",
  "insert into reading_states(item_id,attachment_id,updated_at) values(?1,?2,'2026')",
  "insert into identifiers(id,item_id,kind,normalized_value,display_value) values(?1,?2,'doi',?3,?3)",
  "insert into research_projects(id,title,summary,created_at) values(?1,?2,'Synthetic undo scope','2026')",
  "insert into project_items(project_id,item_id,added_at) values(?1,?2,'2026')",
  "insert into tags(id,name) values(?1,?1)",
  "insert into item_tags(item_id,tag_id) values(?1,?2)",
  "insert into metadata_provenance(item_id,field_name,source_kind,updated_at) values(?1,'url','user','2026')",
  "insert into duplicate_candidates(id,left_item_id,right_item_id,reason,confidence,decision,created_at,decided_at) values(?1,?2,?3,'doi',1,'merge','2026','2026')",
  "insert into merge_operations(id,survivor_item_id,merged_item_id,snapshot_json,state,created_at) values(?1,?2,?3,?4,'applied','2026')",
  "insert into reading_note_sources(block_id,page_id,note_type,color,current_anchor_id,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at)\n        values('undo-reading-source',?1,'annotation','#f4cf65',?2,?3,?4,?5,'Synthetic undo PDF',?6,0,'[]','Synthetic undo quote','','',1,'2026','2026')\n        on conflict(block_id) do update set current_anchor_id=excluded.current_anchor_id,paper_id_snapshot=excluded.paper_id_snapshot,paper_title_snapshot=excluded.paper_title_snapshot,attachment_id_snapshot=excluded.attachment_id_snapshot,updated_at=excluded.updated_at",
  "update merge_operations set snapshot_json=?2 where id=?1"
] as const;
export const undoReadback = [
  "select id,title,archived_at,trashed_at,created_at,updated_at from bibliographic_items where id like 'undo-%' order by id",
  "select id,item_id,attachment_id,content_sha256,page_index,rects_json,quote_exact,selector_json from source_anchors where id like 'undo-%' order by id",
  "select id,item_id,content_sha256,display_name from attachments where id like 'undo-%' order by id",
  "select item_id,attachment_id,page_index,zoom,updated_at,view_state_json from reading_states where item_id like 'undo-%' order by item_id",
  "select id,item_id,kind,normalized_value,display_value from identifiers where id like 'undo-%' order by id",
  "select project_id,item_id,added_at from project_items where project_id like 'undo-%' order by project_id,item_id",
  "select item_id,tag_id from item_tags where tag_id like 'undo-%' order by item_id,tag_id",
  "select item_id,field_name,source_kind,source_reference,confirmed_by_user,updated_at from metadata_provenance where item_id like 'undo-%' order by item_id,field_name",
  "select id,left_item_id,right_item_id,reason,confidence,decision,created_at,decided_at from duplicate_candidates where id like 'undo-%' order by id",
  "select id,survivor_item_id,merged_item_id,snapshot_json,state,created_at,undone_at from merge_operations where id like 'undo-%' order by id",
  "select id,name,description,concept_id from collections where id like 'undo-%' order by id",
  "select id,source_id,target_id,type_id from collection_relations where id like 'undo-%' order by id",
  "select item_id,collection_id from collection_memberships where item_id like 'undo-%' order by item_id,collection_id",
  "select item_id,relation_id from item_relation_assignments where item_id like 'undo-%' order by item_id,relation_id",
  "select revision from collection_state where id=1",
  "select revision from nal_state where id=1",
  "select id,subject,predicate,origin from nal_statements where id like 'undo-%' order by rowid",
  "select id,concept_id,statement_id,note_page_id from nal_annotations where id like 'undo-%' order by rowid",
  "select item_id,title,creators,identifiers,tags,full_text from literature_search where item_id like 'undo-%' order by item_id,rowid",
  "select block_id,page_id,current_anchor_id,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,content_sha256,quote_exact,created_at,updated_at from reading_note_sources where page_id='duplicate-undo-core-note'",
  "select id,title,document_title,status,revision,schema_version,created_at,updated_at,trashed_at from note_pages where id='duplicate-undo-core-note'",
  "select id,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,revision,status,created_at,updated_at from note_blocks where page_id='duplicate-undo-core-note' order by id",
  "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='duplicate-undo-core-note' order by page_revision",
  "select id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision from note_page_catalog where id='duplicate-undo-core-note'",
  "select page_id,body_title from note_catalog_title_cache where page_id='duplicate-undo-core-note'",
  "select page_id,search_text,folded_text from note_catalog_metadata_text where page_id='duplicate-undo-core-note'",
  "select rowid,folded_text from note_catalog_metadata_search where rowid in (select rowid from note_catalog_metadata_text where page_id='duplicate-undo-core-note')",
  "select generation from note_page_catalog_state where id=1",
  "select generation from note_catalog_search_state where id=1",
  "select item_id from {table} where {id_column}=?1",
  "select o.state,o.undone_at,c.decision,c.decided_at,b.archived_at from merge_operations o join duplicate_candidates c on c.id=?2 join bibliographic_items b on b.id=?3 where o.id=?1",
  "select count(*) from {table} where {column}=?1",
  "select count(*) from collection_memberships where item_id=?1",
  "select count(*) from item_relation_assignments where item_id=?1",
  "select count(*) from nal_statements where id=?1",
  "select count(*) from nal_annotations where id=?1",
  "select paper_id_snapshot from reading_note_sources where page_id=?1",
  "select title from bibliographic_items where id=?1",
  "select source_label from note_page_catalog where id=?1",
  "select search_text from note_catalog_metadata_text where page_id=?1",
  "select count(*) from literature_search s join bibliographic_items b on b.id=s.item_id where s.item_id=?1 and s.title=b.title"
] as const;
export const mergeTables = [
  [
    "bibliographic_items",
    "id,item_type,title,abstract_text,issued_year,container_title,volume,issue,pages,url,language,bibtex_key,raw_bibtex,reading_status,archived_at,created_at,updated_at,trashed_at,conference_name,proceedings_title,place",
    "id"
  ],
  [
    "attachments",
    "id,item_id,content_sha256,display_name,attachment_kind,source_path,created_at",
    "id"
  ],
  [
    "source_anchors",
    "id,item_id,attachment_id,content_sha256,selector_version,page_index,page_label,rects_json,quote_exact,quote_prefix,quote_suffix,created_at,selector_json",
    "id"
  ],
  [
    "reading_states",
    "attachment_id,item_id,page_index,zoom,updated_at,view_state_json",
    "item_id"
  ],
  [
    "identifiers",
    "id,item_id,kind,normalized_value,display_value",
    "id"
  ],
  [
    "project_items",
    "project_id,item_id,added_at",
    "project_id,item_id"
  ],
  [
    "item_tags",
    "item_id,tag_id",
    "item_id,tag_id"
  ],
  [
    "metadata_provenance",
    "item_id,field_name,source_kind,source_reference,confirmed_by_user,updated_at",
    "item_id,field_name"
  ],
  [
    "duplicate_candidates",
    "id,left_item_id,right_item_id,reason,confidence,decision,created_at,decided_at",
    "id"
  ],
  [
    "merge_operations",
    "id,survivor_item_id,merged_item_id,snapshot_json,state,created_at,undone_at",
    "id"
  ],
  [
    "collections",
    "id,name,description,concept_id",
    "id"
  ],
  [
    "collection_relations",
    "id,source_id,target_id,type_id",
    "id"
  ],
  [
    "collection_memberships",
    "item_id,collection_id",
    "item_id,collection_id"
  ],
  [
    "item_relation_assignments",
    "item_id,relation_id",
    "item_id,relation_id"
  ],
  [
    "collection_state",
    "id,revision",
    "id"
  ],
  [
    "nal_state",
    "id,revision,legacy_imported,relation_semantics_version",
    "id"
  ],
  [
    "nal_statements",
    "id,subject,predicate,origin",
    "rowid"
  ],
  [
    "nal_annotations",
    "id,concept_id,statement_id,note_page_id",
    "rowid"
  ],
  [
    "nal_concept_kinds",
    "concept_id,kind",
    "concept_id"
  ],
  [
    "nal_relation_rules",
    "relation_concept_id,kind",
    "relation_concept_id"
  ],
  [
    "terms",
    "id,text,normalized_text,language,provenance_kind,revision,created_at,updated_at",
    "id"
  ],
  [
    "concepts",
    "id,label,explanation,disambiguation,domain,tradition,period,provenance_kind,revision,created_at,updated_at,deleted_at",
    "id"
  ],
  [
    "concept_terms",
    "concept_id,term_id,relation_kind,created_at",
    "concept_id,term_id"
  ],
  [
    "research_object_revisions",
    "id,object_kind,object_id,revision,snapshot_json,editor_kind,change_reason,created_at",
    "id"
  ],
  [
    "semantic_representations",
    "id,subject_kind,subject_id,subject_revision,representation_kind,namespace,language,render_version,rendered_text,input_sha256,created_at",
    "id"
  ],
  [
    "embedding_spaces",
    "id,provider_id,region,model_id,model_revision,dimension,scalar_type,distance_metric,normalization,document_input_role,query_input_role,instruction_set_version,created_at,retired_at",
    "id"
  ],
  [
    "embedding_index_generations",
    "id,namespace,embedding_space_id,backend_kind,generation,status,relative_database_path,lance_table,lance_dataset_version,source_high_watermark,index_kind,config_json,member_count,created_at,activated_at,superseded_at",
    "id"
  ],
  [
    "embedding_records",
    "id,representation_id,embedding_space_id,index_generation_id,lance_table,lance_row_id,lance_dataset_version,vector_encoding,vector_norm,generation_run_id,status,error_code,created_at,updated_at,stale_at",
    "id"
  ],
  [
    "embedding_outbox_jobs",
    "id,embedding_record_id,attempt,status,idempotency_key,lease_owner,lease_expires_at,error_code,created_at,started_at,finished_at",
    "id"
  ],
  [
    "concept_search",
    "concept_id,terms,label,explanation,qualifiers",
    "concept_id"
  ],
  [
    "literature_search",
    "item_id,title,creators,identifiers,tags,full_text",
    "item_id,rowid"
  ],
  [
    "reading_note_sources",
    "block_id,page_id,note_type,color,current_anchor_id,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,page_label,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at,selector_json",
    "block_id"
  ],
  [
    "note_pages",
    "id,title,parent_page_id,position,status,is_favorite,revision,schema_version,created_at,updated_at,trashed_at,document_title",
    "id"
  ],
  [
    "note_blocks",
    "id,scope_kind,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,schema_version,revision,status,is_favorite,created_at,updated_at,trashed_at",
    "id"
  ],
  [
    "note_revisions",
    "id,page_id,page_revision,schema_version,document_json,reason,created_at,is_pinned",
    "page_id,page_revision"
  ]
] as const;
export const mergeViews = [
  [
    "noteCatalog",
    "select id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision,catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,catalog_source_key,catalog_source_down,catalog_updated_ms from note_page_catalog where id='duplicate-merge-core-note'"
  ],
  [
    "noteTitleCache",
    "select page_id,body_title from note_catalog_title_cache where page_id='duplicate-merge-core-note'"
  ],
  [
    "noteMetadata",
    "select page_id,search_text,folded_text from note_catalog_metadata_text where page_id='duplicate-merge-core-note'"
  ],
  [
    "noteMetadataSearch",
    "select rowid,folded_text from note_catalog_metadata_search where rowid in (select rowid from note_catalog_metadata_text where page_id='duplicate-merge-core-note')"
  ],
  [
    "noteCatalogState",
    "select generation from note_page_catalog_state where id=1"
  ],
  [
    "noteSearchState",
    "select generation from note_catalog_search_state where id=1"
  ]
] as const;
export const undoViews = [
  [
    "papers",
    "select id,title,archived_at,trashed_at,created_at,updated_at from bibliographic_items where id like 'undo-%' order by id"
  ],
  [
    "anchors",
    "select id,item_id,attachment_id,content_sha256,page_index,rects_json,quote_exact,selector_json from source_anchors where id like 'undo-%' order by id"
  ],
  [
    "attachments",
    "select id,item_id,content_sha256,display_name from attachments where id like 'undo-%' order by id"
  ],
  [
    "readingStates",
    "select item_id,attachment_id,page_index,zoom,updated_at,view_state_json from reading_states where item_id like 'undo-%' order by item_id"
  ],
  [
    "identifiers",
    "select id,item_id,kind,normalized_value,display_value from identifiers where id like 'undo-%' order by id"
  ],
  [
    "projects",
    "select project_id,item_id,added_at from project_items where project_id like 'undo-%' order by project_id,item_id"
  ],
  [
    "tags",
    "select item_id,tag_id from item_tags where tag_id like 'undo-%' order by item_id,tag_id"
  ],
  [
    "provenance",
    "select item_id,field_name,source_kind,source_reference,confirmed_by_user,updated_at from metadata_provenance where item_id like 'undo-%' order by item_id,field_name"
  ],
  [
    "candidates",
    "select id,left_item_id,right_item_id,reason,confidence,decision,created_at,decided_at from duplicate_candidates where id like 'undo-%' order by id"
  ],
  [
    "operations",
    "select id,survivor_item_id,merged_item_id,snapshot_json,state,created_at,undone_at from merge_operations where id like 'undo-%' order by id"
  ],
  [
    "collections",
    "select id,name,description,concept_id from collections where id like 'undo-%' order by id"
  ],
  [
    "relations",
    "select id,source_id,target_id,type_id from collection_relations where id like 'undo-%' order by id"
  ],
  [
    "memberships",
    "select item_id,collection_id from collection_memberships where item_id like 'undo-%' order by item_id,collection_id"
  ],
  [
    "assignments",
    "select item_id,relation_id from item_relation_assignments where item_id like 'undo-%' order by item_id,relation_id"
  ],
  [
    "collectionRevision",
    "select revision from collection_state where id=1"
  ],
  [
    "nalRevision",
    "select revision from nal_state where id=1"
  ],
  [
    "statements",
    "select id,subject,predicate,origin from nal_statements where id like 'undo-%' order by rowid"
  ],
  [
    "annotations",
    "select id,concept_id,statement_id,note_page_id from nal_annotations where id like 'undo-%' order by rowid"
  ],
  [
    "literatureSearch",
    "select item_id,title,creators,identifiers,tags,full_text from literature_search where item_id like 'undo-%' order by item_id,rowid"
  ],
  [
    "readingSources",
    "select block_id,page_id,current_anchor_id,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,content_sha256,quote_exact,created_at,updated_at from reading_note_sources where page_id='duplicate-undo-core-note'"
  ],
  [
    "notePage",
    "select id,title,document_title,status,revision,schema_version,created_at,updated_at,trashed_at from note_pages where id='duplicate-undo-core-note'"
  ],
  [
    "noteBlocks",
    "select id,page_id,parent_block_id,position,block_type,props_json,content_json,plain_text,revision,status,created_at,updated_at from note_blocks where page_id='duplicate-undo-core-note' order by id"
  ],
  [
    "noteRevisions",
    "select id,page_id,page_revision,schema_version,document_json,reason,created_at from note_revisions where page_id='duplicate-undo-core-note' order by page_revision"
  ],
  [
    "noteCatalog",
    "select id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision from note_page_catalog where id='duplicate-undo-core-note'"
  ],
  [
    "noteTitleCache",
    "select page_id,body_title from note_catalog_title_cache where page_id='duplicate-undo-core-note'"
  ],
  [
    "noteMetadata",
    "select page_id,search_text,folded_text from note_catalog_metadata_text where page_id='duplicate-undo-core-note'"
  ],
  [
    "noteMetadataSearch",
    "select rowid,folded_text from note_catalog_metadata_search where rowid in (select rowid from note_catalog_metadata_text where page_id='duplicate-undo-core-note')"
  ],
  [
    "noteCatalogState",
    "select generation from note_page_catalog_state where id=1"
  ],
  [
    "noteSearchState",
    "select generation from note_catalog_search_state where id=1"
  ]
] as const;
export function sql(values:readonly string[],index:number):string {const value=values[index];if(value===undefined)throw new Error(`original SQL index ${index} missing`);return value;}
