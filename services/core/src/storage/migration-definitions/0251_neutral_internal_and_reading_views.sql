-- Migration 251: publish neutral Core read views for internal agent conversation
-- bindings and reading-note source snapshots so Core SQL never embeds legacy
-- domain-named tables or columns.

create view agent_internal_conversation_bindings as
select conversation_id from agent_paper_analysis_bindings
union
select conversation_id from agent_legacy_ai_run_bindings;

create view reading_note_source_snapshots as
select block_id, page_id, note_type, current_anchor_id,
       paper_id_snapshot as source_id_snapshot,
       paper_title_snapshot as source_title_snapshot,
       attachment_id_snapshot, content_sha256, page_index, page_label,
       rects_json, quote_exact, quote_prefix, quote_suffix,
       selector_json, locator_version
from reading_note_sources;
