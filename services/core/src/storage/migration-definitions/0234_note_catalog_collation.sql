
-- Rebuild all derived note and writing-catalog keys for the pinned TypeScript
-- DuckDB/ICU projection. Canonical documents and file revisions are unchanged.
update note_page_catalog set
 (catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,
  catalog_source_key,catalog_source_down) = (
    with keys as materialized (
      select ra_note_sort_key_v1(note_page_catalog.title) as title_key,
        ra_note_sort_key_v1(case note_page_catalog.category when 'independent' then '独立笔记' else '附属笔记' end) as category_key,
        ra_note_sort_key_v1(note_page_catalog.source_label) as source_key
    ) select title_key,ra_note_reverse_key_v1(title_key),category_key,ra_note_reverse_key_v1(category_key),
      source_key,ra_note_reverse_key_v1(source_key) from keys
 );
update writing_note_catalog set
 title_key=ra_note_sort_key_v1(title), title_down=ra_note_reverse_key_v1(ra_note_sort_key_v1(title)),
 source_key=ra_note_sort_key_v1(source_label), source_down=ra_note_reverse_key_v1(ra_note_sort_key_v1(source_label)),
 metadata_text=ra_note_fold_v1(title || ' ' || source_label);
update writing_note_catalog_body set folded_text=ra_note_fold_v1(search_text);
update note_catalog_order_state set collation_version='duckdb-wasm-1.32.0/icu-66.1/zh-CN/kn-primary/hex-bytes/v1' where id=1;
