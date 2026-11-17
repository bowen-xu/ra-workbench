// Exact SQL literals from original standalone Notes tests, Workbench c54f796.
export const SQL: Readonly<Record<string, readonly string[]>> = {
  "lifecycle:failed_permanent_page_delete_rolls_back_preservation_and_asset_pins": [
    "create trigger reject_note_purge before delete on note_pages\n        begin select raise(abort,'synthetic permanent delete failure'); end;",
    "select checkpoint_json from hbs_preservations where kind='note' and resource_id=?1",
    "select count(*) from content_object_gc_candidates where content_sha256=?1"
  ],
  "lifecycle:permanent_page_delete_releases_preservation_only_assets_after_restore_and_keeps_shared_assets": [
    "select count(*) from note_block_assets",
    "select checkpoint_json from hbs_preservations where kind='note' and resource_id=?1",
    "select (select count(*) from hbs_preservations where kind='note' and resource_id=?1),\n                (select count(*) from content_object_gc_candidates where content_sha256=?2)",
    "select julianday(not_before)-julianday('now'),reason from content_object_gc_candidates where content_sha256=?1"
  ],
  "lifecycle:has_content_reference": [
    "select exists(select 1 from content_object_references where content_sha256=?1)"
  ],
  "lifecycle:preserve_page_assets": [
    "select checkpoint_json from hbs_preservations where kind='note' and resource_id=?1"
  ],
  "lifecycle:insert_preserved_asset": [
    "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n         values (?1, ?2, 'image/png', ?3, 'now')"
  ],
  "lifecycle:permanent_page_delete_cleans_only_unshared_managed_assets": [
    "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, ?2, 'image/png', 5, 'now')"
  ],
  "lifecycle:permanent_reading_note_delete_preserves_broken_reference_snapshot": [
    "select count(*) from source_anchors where id = ?1"
  ],
  "lifecycle:permanent_page_delete_requires_trash_and_preserves_broken_backlink_snapshot": [],
  "lifecycle:insert_paper_fixture": [
    "insert into bibliographic_items (id, item_type, title, created_at, updated_at) values ('paper-1', 'journalArticle', 'Traceable Notes', 'now', 'now')",
    "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at) values (?1, 'aa/original.pdf', 'application/pdf', 10, 'now')",
    "insert into attachments (id, item_id, content_sha256, display_name, attachment_kind, created_at) values ('attachment-1', 'paper-1', ?1, 'paper.pdf', 'pdf', 'now')"
  ],
  "lifecycle:migrated_connection": [],
  "navigation:navigation_rolls_back_all_bodies_and_favorites_when_a_later_cas_fails": [],
  "navigation:favorite_order_upgrades_188_reopens_and_rejects_stale_reorders_without_touching_edit_times": [
    "update note_pages set updated_at='2026-10-20T00:00:00Z' where id=?1",
    "update note_pages set updated_at='2026-10-21T00:00:00Z' where id=?1"
  ],
  "navigation:favorite": [],
  "navigation:page": [],
  "page-entries:failure_to_preserve_baseline_rolls_back_trash_and_entry_removal": [
    "update hbs_note_baselines set baseline_json='{}' where page_id=?1",
    "select count(*) from note_metadata_batch_receipts where operation_id='failed-trash'"
  ],
  "page-entries:legacy_entry_lifecycle_advances_only_its_baseline_scope_and_restores_the_entrance": [],
  "page-entries:recognizes_older_creation_receipt_and_keeps_a_later_ordinary_reference": [],
  "page-entries:removes_only_marked_entrances_and_preserves_pending_body_and_nested_text": [],
  "page-entries:trash": [],
  "page-entries:commit": [],
  "page-entries:link": [],
  "page-entries:page": [],
  "page-entry-lifecycle:failed_paste_rolls_back_target_source_baseline_and_receipt_then_same_request_can_retry": [
    "create trigger fail_paste_baseline before update on hbs_note_baselines begin select raise(abort,'synthetic paste failure');end;",
    "drop trigger fail_paste_baseline",
    "select revision from note_pages where id=?1",
    "select revision from note_pages where id=?1"
  ],
  "page-entry-lifecycle:another_owned_entrance_retains_target_but_ordinary_links_do_not_own_lifecycle": [],
  "page-entry-lifecycle:pasting_into_another_page_restores_the_owned_tree_and_detaches_legacy_parentage": [
    "select parent_page_id from note_pages where id=?1"
  ],
  "page-entry-lifecycle:cut_paste_and_history_restore_one_page_without_another_review_or_undo_stack": [
    "select count(*) from note_pages where id=?1"
  ],
  "page-entry-lifecycle:state": [
    "select status from note_pages where id=?1"
  ],
  "page-entry-lifecycle:write": [],
  "page-entry-lifecycle:entry": [],
  "page-entry-lifecycle:page": [],
  "reading-link-migration:position_annotation_moves_atomically_without_a_quote_or_duplicate_document": [
    "select rects_json from source_anchors where id=?1"
  ],
  "reading-link-migration:reading_document_upgrade_preserves_literal_text_identity_properties_and_old_links": [
    "insert into note_pages(id,title,created_at,updated_at) values('collision','Ordinary page','now','now');\n      insert into tags(id,name) values('tag','Migration tag');\n      insert into research_projects(id,title,summary,created_at) values('project','Migration project','','now');\n      insert into note_blocks(id,scope_kind,block_type,content_json,props_json,status,is_favorite,revision,created_at,updated_at,trashed_at)\n      values('collision','reading','reading_annotation','{\"body\":\"# Literal\\n\\n**text**\\n\"}','{\"color\":\"#112233\"}','trashed',1,7,'created','modified','deleted');\n      insert into note_blocks(id,scope_kind,block_type,content_json,created_at,updated_at)\n      values('empty','reading','reading_page_note','{\"body\":\"\"}','created','modified');\n      insert into reading_note_tags(block_id,tag_id) values('collision','tag');\n      insert into project_reading_notes(block_id,project_id,added_at) values('collision','project','linked');\n      insert into note_links(id,source_page_id,target_kind,target_id,relation_type,target_snapshot_json,created_at)\n      values('old-link','collision','reading_note','collision','reference','{\"labelSnapshot\":\"Retained\",\"quoteSnapshot\":\"Quote\"}','created');",
    "insert into reading_note_sources(block_id,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,content_sha256,page_index,quote_exact,created_at,updated_at) values(?1,'deleted-paper','Retained paper','deleted-pdf',?2,3,'Quote','created','modified')",
    "select title from note_pages where id='collision'",
    "select count(*) from reading_note_page_map",
    "select count(*) from note_blocks where scope_kind='reading'",
    "select count(*) from pragma_foreign_key_check"
  ],
  "reading-link-migration:legacy_annotation_migration_preserves_ids_and_source_snapshot": [
    "pragma foreign_keys = on;\n         create table research_projects(id text primary key, title text not null);\n         create table tags(id text primary key, name text not null);\n         create table content_objects(sha256 text primary key, relative_path text not null, mime_type text not null, byte_size integer not null, created_at text not null);\n         create table bibliographic_items(id text primary key, title text not null, trashed_at text);\n         create table attachments(id text primary key, item_id text, content_sha256 text, display_name text);\n         create table source_anchors(id text primary key, item_id text, attachment_id text, content_sha256 text, selector_version integer, page_index integer, page_label text, rects_json text, quote_exact text, quote_prefix text, quote_suffix text, created_at text);\n         create table annotations(id text primary key, anchor_id text, annotation_type text, color text, body text, created_at text, updated_at text);\n         insert into bibliographic_items values ('paper', 'Legacy Paper', null);\n         insert into content_objects values ('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'a.pdf', 'application/pdf', 1, 'now');\n         insert into attachments values ('attachment', 'paper', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'legacy.pdf');\n         insert into source_anchors values ('anchor', 'paper', 'attachment', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 1, 4, '5', '[]', 'quote', '', '', 'now');\n         insert into annotations values ('legacy-note', 'anchor', 'note', '#fff000', 'body', 'now', 'now');",
    "select b.id, b.block_type, s.quote_exact from note_blocks b join reading_note_sources s on s.block_id = b.id",
    "select (select count(*) from annotations), (select count(*) from reading_note_sources)"
  ],
  "reading-link-migration:links_backlinks_and_search_are_rebuildable": [],
  "reading-link-migration:reading_note_survives_source_deletion_and_shares_one_lifecycle": [
    "select a.selector_version, s.locator_version\n             from source_anchors a join reading_note_sources s on s.current_anchor_id = a.id\n             where s.block_id = ?1",
    "select count(*) from source_anchors",
    "delete from bibliographic_items where id = 'paper-1'"
  ],
  "notes:insert_reading_fixture": [
    "insert into note_pages(id,title,created_at,updated_at) values(?1,'Retained paper','now','now')",
    "insert into reading_note_page_map(legacy_id,page_id) values(?1,?2)",
    "insert into note_blocks(id,scope_kind,page_id,block_type,content_json,plain_text,created_at,updated_at) values(?1,'page',?2,'paragraph',?3,?4,'now','now')",
    "insert into reading_note_sources(block_id,page_id,note_type,color,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at) values(?1,?2,'annotation','#f4cf65','missing-paper','Retained paper title','missing-attachment','',?3,2,'[]','Original quoted evidence','Before','After',1,'now','now')"
  ],
  "notes:document_save_tracks_managed_assets_and_semantic_links": [
    "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n         values (?1, 'bb/bb/asset', 'image/png', 3, 'now')",
    "select count(*) from note_block_assets where block_id = 'asset-block'"
  ],
  "notes:page_move_reorders_siblings_without_duplicate_positions": [],
  "notes:child_page_creation_preserves_the_requested_parent_block_position": [],
  "notes:child_pages_are_transactional_document_blocks": [],
  "notes:page_tree_rejects_cycles": [],
  "notes:first_autosave_keeps_a_recoverable_baseline_after_metadata_changes": [
    "select count(*) from note_revisions where page_id = ?1"
  ],
  "notes:page_document_save_is_versioned_and_atomic": [],
  "notes:insert_paper_fixture": [
    "insert into bibliographic_items\n         (id, item_type, title, created_at, updated_at)\n         values ('paper-1', 'journalArticle', 'Traceable Notes', 'now', 'now')",
    "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n         values (?1, 'aa/original.pdf', 'application/pdf', 10, 'now')",
    "insert into attachments\n         (id, item_id, content_sha256, display_name, attachment_kind, created_at)\n         values ('attachment-1', 'paper-1', ?1, 'paper.pdf', 'pdf', 'now')"
  ],
  "notes:ipc_output_omits_absent_optional_fields": [],
  "notes:migrated_connection": [],
  "note-index:note_index_origin_links_upgrade_and_reopen": [
    "delete from bibliographic_items where id='paper-1'"
  ],
  "note-index:draft": [],
  "performance:dense_library_rebuild_and_search_stay_within_p0_budgets": [
    "insert into note_pages\n             (id, title, position, status, is_favorite, revision, schema_version, created_at, updated_at)\n             values (?1, ?2, ?3, 'active', 0, 0, 1, 'now', 'now')",
    "insert into note_blocks\n             (id, scope_kind, page_id, position, block_type, props_json, content_json, plain_text,\n              schema_version, revision, status, is_favorite, created_at, updated_at)\n             values (?1, 'page', ?2, 0, 'paragraph', '{}', '{\"kind\":\"inline\",\"items\":[]}',\n                     ?3, 1, 0, 'active', 0, 'now', 'now')"
  ]
};
export function sql(owner: string, index: number): string {const value = SQL[owner]?.[index]; if (value === undefined) throw new Error(`missing original Notes SQL ${owner}/${index}`); return value;}
