-- Squashed schema baseline at version 0 (Research Assistant 0.8.0+).
-- Future migrations increment from 1 onward (1_..., 2_...).

CREATE TABLE research_projects (
             id text primary key,
             title text not null check(length(title) between 1 and 120),
             summary text not null check(length(summary) <= 600),
             created_at text not null
         );
CREATE TABLE creators (
    id text primary key,
    family_name text not null default '',
    given_name text not null default '',
    literal_name text not null default ''
);
CREATE TABLE item_creators (
    item_id text not null references bibliographic_items(id) on delete cascade,
    creator_id text not null references creators(id) on delete cascade,
    role text not null,
    position integer not null check(position >= 0),
    primary key (item_id, role, position)
);
CREATE TABLE metadata_provenance (
    item_id text not null references bibliographic_items(id) on delete cascade,
    field_name text not null,
    source_kind text not null,
    source_reference text,
    confirmed_by_user integer not null default 0 check(confirmed_by_user in (0, 1)),
    updated_at text not null,
    primary key (item_id, field_name)
);
CREATE TABLE content_objects (
    sha256 text primary key check(length(sha256) = 64),
    relative_path text not null unique,
    mime_type text not null,
    byte_size integer not null check(byte_size >= 0),
    created_at text not null
);
CREATE TABLE attachments (
    id text primary key,
    item_id text references bibliographic_items(id) on delete cascade,
    content_sha256 text not null references content_objects(sha256) on delete restrict,
    display_name text not null,
    attachment_kind text not null default 'pdf',
    source_path text,
    created_at text not null
);
CREATE TABLE import_jobs (
    id text primary key,
    source_kind text not null,
    state text not null check(state in ('queued', 'running', 'completed', 'completed_with_errors', 'failed', 'cancelled', 'interrupted')),
    total_count integer not null default 0,
    completed_count integer not null default 0,
    created_at text not null,
    updated_at text not null
, cancellation_requested integer not null default 0
    check(cancellation_requested in (0, 1)));
CREATE TABLE import_results (
    id text primary key,
    job_id text not null references import_jobs(id) on delete cascade,
    input_label text not null,
    state text not null check(state in ('pending', 'imported', 'duplicate', 'failed', 'cancelled')),
    item_id text references bibliographic_items(id) on delete set null,
    error_code text,
    error_message text,
    raw_input text,
    created_at text not null
, updated_at text);
CREATE TABLE duplicate_candidates (
    id text primary key,
    left_item_id text not null references bibliographic_items(id) on delete cascade,
    right_item_id text not null references bibliographic_items(id) on delete cascade,
    reason text not null,
    confidence real not null check(confidence between 0 and 1),
    decision text check(decision in ('keep_both', 'merge', 'dismiss')),
    created_at text not null,
    decided_at text,
    check(left_item_id <> right_item_id)
);
CREATE TABLE tags (
    id text primary key,
    name text not null collate nocase unique
);
CREATE TABLE item_tags (
    item_id text not null references bibliographic_items(id) on delete cascade,
    tag_id text not null references tags(id) on delete cascade,
    primary key (item_id, tag_id)
);
CREATE TABLE source_anchors (
    id text primary key,
    item_id text not null references bibliographic_items(id) on delete cascade,
    attachment_id text not null references attachments(id) on delete cascade,
    content_sha256 text not null references content_objects(sha256) on delete restrict,
    selector_version integer not null default 1,
    page_index integer not null check(page_index >= 0),
    page_label text,
    rects_json text not null default '[]' check(json_valid(rects_json)),
    quote_exact text not null default '',
    quote_prefix text not null default '',
    quote_suffix text not null default '',
    created_at text not null
, selector_json text
check (
    selector_json is null
    or (
        json_valid(selector_json)
        and json_extract(selector_json, '$.schemaVersion') = 2
        and json_type(selector_json, '$.segments') = 'array'
        and json_array_length(selector_json, '$.segments') between 1 and 2
    )
));
CREATE TABLE annotations (
    id text primary key,
    anchor_id text not null references source_anchors(id) on delete cascade,
    annotation_type text not null check(annotation_type in ('highlight', 'note')),
    color text not null default '#f4cf65',
    body text not null default '',
    created_at text not null,
    updated_at text not null
);
CREATE VIRTUAL TABLE literature_search using fts5(
    item_id unindexed,
    title,
    creators,
    identifiers,
    tags,
    full_text,
    tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE identifiers (
    id text primary key,
    item_id text not null references bibliographic_items(id) on delete cascade,
    kind text not null,
    normalized_value text not null,
    display_value text not null
);
CREATE TABLE attachment_page_texts (
    attachment_id text not null references attachments(id) on delete cascade,
    page_index integer not null check(page_index >= 0),
    page_text text not null,
    indexed_at text not null,
    primary key (attachment_id, page_index)
);
CREATE TABLE full_text_index_jobs (
    attachment_id text primary key references attachments(id) on delete cascade,
    state text not null check(state in ('running', 'completed', 'failed', 'interrupted')),
    page_count integer not null default 0,
    error_message text,
    updated_at text not null
);
CREATE TABLE metadata_candidates (
    id text primary key,
    item_id text references bibliographic_items(id) on delete cascade,
    source_kind text not null,
    source_reference text,
    draft_json text not null check(json_valid(draft_json)),
    raw_payload text,
    state text not null default 'pending'
        check(state in ('pending', 'applied', 'rejected')),
    created_at text not null,
    decided_at text
, import_result_id text
    references import_results(id) on delete set null);
CREATE TABLE merge_operations (
    id text primary key,
    survivor_item_id text not null references bibliographic_items(id) on delete restrict,
    merged_item_id text not null references bibliographic_items(id) on delete restrict,
    snapshot_json text not null check(json_valid(snapshot_json)),
    state text not null default 'applied' check(state in ('applied', 'undone')),
    created_at text not null,
    undone_at text,
    check(survivor_item_id <> merged_item_id)
);
CREATE TABLE claims (
    id text primary key,
    project_id text references research_projects(id) on delete cascade,
    statement text not null check(length(trim(statement)) > 0),
    origin text not null default 'user' check(origin in ('user', 'ai')),
    created_at text not null,
    updated_at text not null
, revision integer not null default 1 check(revision >= 1), provenance_kind text not null default 'human_original'
    check(provenance_kind in ('human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit', 'legacy_ai')), epistemic_role text not null default 'assertion'
    check(epistemic_role in ('assertion', 'source_paraphrase', 'synthesis', 'inference', 'hypothesis', 'question', 'working_note')));
CREATE TABLE evidence_links (
    id text primary key,
    claim_id text not null references claims(id) on delete cascade,
    anchor_id text not null references source_anchors(id) on delete restrict,
    stance text not null check(stance in ('supports', 'opposes', 'context')),
    rationale text not null default '',
    created_at text not null,
    unique(claim_id, anchor_id, stance)
);
CREATE TABLE manuscripts (
    id text primary key,
    project_id text not null references research_projects(id) on delete cascade,
    title text not null check(length(title) between 1 and 180),
    root_path text not null default 'main.tex',
    status text not null default 'active' check(status in ('active', 'archived')),
    created_at text not null,
    updated_at text not null
, last_successful_compile_run_id text);
CREATE TABLE manuscript_files (
    manuscript_id text not null references manuscripts(id) on delete cascade,
    relative_path text not null,
    file_kind text not null check(file_kind in ('tex', 'bib', 'image', 'style', 'other')),
    byte_size integer not null check(byte_size >= 0),
    sha256 text not null check(length(sha256) = 64),
    modified_at text not null,
    primary key (manuscript_id, relative_path)
);
CREATE TABLE writing_sessions (
    manuscript_id text primary key references manuscripts(id) on delete cascade,
    open_paths_json text not null default '[]' check(json_valid(open_paths_json)),
    active_path text,
    cursor_state_json text not null default '{}' check(json_valid(cursor_state_json)),
    layout_state_json text not null default '{}' check(json_valid(layout_state_json)),
    updated_at text not null
);
CREATE TABLE manuscript_compile_runs (
    id text primary key,
    manuscript_id text not null references manuscripts(id) on delete cascade,
    engine text not null check(engine in ('pdflatex', 'xelatex', 'lualatex')),
    root_path text not null,
    status text not null check(status in ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'timed_out', 'interrupted')),
    input_hash text,
    toolchain_json text not null default '{}' check(json_valid(toolchain_json)),
    raw_output text not null default '',
    exit_code integer,
    cancellation_requested integer not null default 0 check(cancellation_requested in (0, 1)),
    created_at text not null,
    started_at text,
    finished_at text
);
CREATE TABLE manuscript_compile_diagnostics (
    id text primary key,
    run_id text not null references manuscript_compile_runs(id) on delete cascade,
    severity text not null check(severity in ('error', 'warning', 'info')),
    message text not null,
    relative_path text,
    line integer check(line is null or line >= 1),
    column_number integer check(column_number is null or column_number >= 1),
    position integer not null check(position >= 0)
);
CREATE TABLE manuscript_compile_artifacts (
    id text primary key,
    run_id text not null references manuscript_compile_runs(id) on delete cascade,
    artifact_kind text not null check(artifact_kind in ('pdf', 'log', 'synctex')),
    content_sha256 text references content_objects(sha256) on delete restrict,
    cache_relative_path text,
    byte_size integer not null check(byte_size >= 0),
    check(content_sha256 is not null or cache_relative_path is not null),
    unique(run_id, artifact_kind)
);
CREATE TABLE managed_bibliographies (
    manuscript_id text primary key references manuscripts(id) on delete cascade,
    relative_path text not null default 'references.bib',
    content_hash text,
    status text not null default 'ready'
        check(status in ('ready', 'conflict', 'write_error')),
    generated_at text,
    projection_version integer not null default 1
);
CREATE TABLE manuscript_recovery_drafts (
    manuscript_id text not null references manuscripts(id) on delete cascade,
    relative_path text not null,
    base_sha256 text not null check(length(base_sha256) = 64),
    content text not null,
    updated_at text not null,
    primary key (manuscript_id, relative_path)
);
CREATE TABLE note_pages (
    id text primary key,
    title text not null check(length(title) between 1 and 240),
    parent_page_id text references note_pages(id) on delete set null,
    position integer not null default 0 check(position >= 0),
    status text not null default 'active' check(status in ('active', 'archived', 'trashed')),
    is_favorite integer not null default 0 check(is_favorite in (0, 1)),
    revision integer not null default 0 check(revision >= 0),
    schema_version integer not null default 1 check(schema_version >= 1),
    created_at text not null,
    updated_at text not null,
    trashed_at text
, document_title text
    check (document_title is null or (
        length(document_title) <= 240
        and instr(document_title, char(10)) = 0
        and instr(document_title, char(13)) = 0
    )));
CREATE TABLE note_blocks (
    id text primary key,
    scope_kind text not null check(scope_kind in ('page', 'reading')),
    page_id text references note_pages(id) on delete cascade,
    parent_block_id text references note_blocks(id) on delete cascade,
    position integer not null default 0 check(position >= 0),
    block_type text not null,
    props_json text not null default '{}' check(json_valid(props_json)),
    content_json text not null default '{"kind":"none"}' check(json_valid(content_json)),
    plain_text text not null default '',
    schema_version integer not null default 1 check(schema_version >= 1),
    revision integer not null default 0 check(revision >= 0),
    status text not null default 'active' check(status in ('active', 'archived', 'trashed')),
    is_favorite integer not null default 0 check(is_favorite in (0, 1)),
    created_at text not null,
    updated_at text not null,
    trashed_at text,
    check((scope_kind = 'page' and page_id is not null) or (scope_kind = 'reading' and page_id is null))
);
CREATE TABLE note_links (
    id text primary key,
    source_page_id text not null references note_pages(id) on delete cascade,
    source_block_id text references note_blocks(id) on delete set null,
    target_kind text not null check(target_kind in ('note_page', 'reading_note', 'paper', 'claim', 'manuscript')),
    target_id text not null,
    relation_type text not null check(relation_type in ('reference', 'mention', 'derived_from')),
    target_snapshot_json text not null default '{}' check(json_valid(target_snapshot_json)),
    created_at text not null,
    unique(source_page_id, source_block_id, target_kind, target_id, relation_type)
);
CREATE TABLE note_page_tags (
    page_id text not null references note_pages(id) on delete cascade,
    tag_id text not null references tags(id) on delete cascade,
    primary key (page_id, tag_id)
);
CREATE TABLE project_note_pages (
    project_id text not null references research_projects(id) on delete cascade,
    page_id text not null references note_pages(id) on delete cascade,
    added_at text not null,
    primary key (project_id, page_id)
);
CREATE TABLE note_revisions (
    id text primary key,
    page_id text not null references note_pages(id) on delete cascade,
    page_revision integer not null check(page_revision >= 0),
    schema_version integer not null check(schema_version >= 1),
    document_json text not null check(json_valid(document_json)),
    reason text not null check(reason in ('autosave', 'manual', 'import', 'restore', 'structure')),
    created_at text not null, is_pinned integer not null default 0
    check (is_pinned in (0, 1)),
    unique(page_id, page_revision)
);
CREATE TABLE note_block_assets (
    block_id text not null references note_blocks(id) on delete cascade,
    content_sha256 text not null references content_objects(sha256) on delete restrict,
    display_name text not null,
    mime_type text not null,
    created_at text not null,
    primary key (block_id, content_sha256)
);
CREATE VIRTUAL TABLE note_search using fts5(
    object_id unindexed,
    object_kind unindexed,
    title,
    body,
    citation_text,
    paper_title,
    creators,
    tags,
    project_titles,
    source_state unindexed,
    updated_at unindexed,
    tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE note_index_state (
    id integer primary key check(id = 1),
    schema_version integer not null check(schema_version >= 1),
    state text not null check(state in ('ready', 'dirty', 'rebuilding', 'failed')),
    last_rebuilt_at text,
    last_error_code text
);
CREATE TABLE note_revision_assets (
    revision_id text not null references note_revisions(id) on delete cascade,
    content_sha256 text not null references content_objects(sha256) on delete restrict,
    primary key (revision_id, content_sha256)
);
CREATE TABLE content_object_gc_candidates (
    content_sha256 text primary key references content_objects(sha256) on delete cascade,
    unreferenced_since text not null,
    not_before text not null,
    reason text not null check(reason in (
        'never_attached',
        'live_reference_removed',
        'revision_pruned',
        'reconciliation'
    )),
    attempt_count integer not null default 0 check(attempt_count >= 0),
    last_attempt_at text,
    last_error_code text
);
CREATE TABLE content_gc_state (
    id integer primary key check(id = 1),
    backfill_status text not null check(backfill_status in ('pending', 'running', 'complete', 'blocked')),
    backfill_cursor text,
    job_state text not null check(job_state in ('idle', 'running', 'interrupted', 'failed')),
    last_mark_at text,
    last_sweep_at text,
    last_success_count integer not null default 0 check(last_success_count >= 0),
    last_success_bytes integer not null default 0 check(last_success_bytes >= 0),
    last_error_code text,
    updated_at text not null
);
CREATE TABLE structured_reading_units (
    id text primary key,
    project_id text references research_projects(id) on delete set null,
    paper_id text references bibliographic_items(id) on delete set null,
    unit_kind text not null check(unit_kind in (
        'research_question', 'approach', 'key_result', 'conclusion', 'limitation',
        'open_question', 'argument', 'objection', 'response', 'other'
    )),
    title text not null default '' check(length(title) <= 240),
    body text not null check(length(trim(body)) > 0),
    provenance_kind text not null default 'human_original'
        check(provenance_kind in ('human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit')),
    epistemic_role text not null check(epistemic_role in (
        'source_paraphrase', 'synthesis', 'inference', 'hypothesis', 'question', 'working_note'
    )),
    revision integer not null default 1 check(revision >= 1),
    created_at text not null,
    updated_at text not null
, reverted_at text);
CREATE TABLE reading_unit_evidence_links (
    id text primary key,
    reading_unit_id text not null references structured_reading_units(id) on delete cascade,
    anchor_id text not null references source_anchors(id) on delete restrict,
    stance text not null check(stance in ('supports', 'opposes', 'context')),
    rationale text not null default '',
    created_at text not null,
    unique(reading_unit_id, anchor_id, stance)
);
CREATE TABLE terms (
    id text primary key,
    text text not null check(length(trim(text)) > 0 and length(text) <= 500),
    normalized_text text not null check(length(normalized_text) > 0),
    language text not null default '' check(length(language) <= 32),
    provenance_kind text not null default 'human_original'
        check(provenance_kind in ('human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit')),
    revision integer not null default 1 check(revision >= 1),
    created_at text not null,
    updated_at text not null,
    unique(normalized_text, language)
);
CREATE TABLE concept_terms (
    concept_id text not null references concepts(id) on delete cascade,
    term_id text not null references terms(id) on delete restrict,
    relation_kind text not null check(relation_kind in ('preferred', 'alias', 'translation', 'abbreviation')),
    created_at text not null,
    primary key(concept_id, term_id)
);
CREATE TABLE term_usages (
    id text primary key,
    term_id text not null references terms(id) on delete restrict,
    concept_id text references concepts(id) on delete restrict,
    anchor_id text not null references source_anchors(id) on delete restrict,
    usage_text text not null default '',
    provenance_kind text not null default 'human_original'
        check(provenance_kind in ('human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit')),
    revision integer not null default 1 check(revision >= 1),
    created_at text not null,
    updated_at text not null,
    unique(term_id, anchor_id, concept_id)
);
CREATE TABLE definition_claims (
    id text primary key,
    concept_id text not null references concepts(id) on delete cascade,
    statement text not null check(length(trim(statement)) > 0),
    scope_note text not null default '',
    provenance_kind text not null default 'human_original'
        check(provenance_kind in ('human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit')),
    epistemic_role text not null default 'definition' check(epistemic_role = 'definition'),
    revision integer not null default 1 check(revision >= 1),
    created_at text not null,
    updated_at text not null
);
CREATE TABLE definition_claim_evidence_links (
    id text primary key,
    definition_claim_id text not null references definition_claims(id) on delete cascade,
    anchor_id text not null references source_anchors(id) on delete restrict,
    stance text not null check(stance in ('supports', 'opposes', 'context')),
    rationale text not null default '',
    created_at text not null,
    unique(definition_claim_id, anchor_id, stance)
);
CREATE TABLE "research_object_revisions" (
    id text primary key,
    object_kind text not null check(object_kind in (
        'claim', 'reading_unit', 'term', 'concept', 'term_usage', 'definition_claim',
        'relation_assertion'
    )),
    object_id text not null,
    revision integer not null check(revision >= 1),
    snapshot_json text not null check(json_valid(snapshot_json)),
    editor_kind text not null check(editor_kind in ('human', 'migration', 'ai_review', 'system')),
    change_reason text not null default '',
    created_at text not null,
    unique(object_kind, object_id, revision)
);
CREATE TABLE relation_assertion_evidence_links (
    id text primary key,
    relation_assertion_id text not null references relation_assertions(id) on delete cascade,
    anchor_id text not null references source_anchors(id) on delete restrict,
    stance text not null check(stance in ('supports', 'opposes', 'context')),
    rationale text not null default '' check(length(rationale) <= 2000),
    created_at text not null,
    unique(relation_assertion_id, anchor_id, stance)
);
CREATE TABLE reading_profiles (
    id text not null,
    version integer not null check(version >= 1),
    profile_kind text not null check(profile_kind in (
        'generic', 'technical_empirical', 'philosophical_conceptual'
    )),
    label text not null check(length(label) between 1 and 120),
    description text not null check(length(description) between 1 and 1000),
    field_kinds_json text not null check(json_valid(field_kinds_json)),
    review_status text not null check(review_status = 'approved'),
    created_at text not null,
    primary key(id, version)
);
CREATE TABLE paper_reading_profile_selections (
    paper_id text primary key references bibliographic_items(id) on delete cascade,
    profile_refs_json text not null check(json_valid(profile_refs_json)),
    revision integer not null check(revision >= 1),
    created_at text not null,
    updated_at text not null
);
CREATE TABLE paper_reading_profile_selection_revisions (
    id text primary key,
    paper_id text not null,
    revision integer not null check(revision >= 1),
    profile_refs_json text not null check(json_valid(profile_refs_json)),
    change_reason text not null default '',
    created_at text not null,
    unique(paper_id, revision)
);
CREATE TABLE concept_identity_events (
    id text primary key,
    operation text not null check(operation in ('merge', 'split')),
    survivor_concept_id text not null references concepts(id) on delete restrict,
    source_concept_ids_json text not null check(
        json_valid(source_concept_ids_json)
        and json_type(source_concept_ids_json) = 'array'
        and json_array_length(source_concept_ids_json) between 1 and 10
    ),
    snapshot_json text not null check(json_valid(snapshot_json)),
    rationale text not null default '' check(length(rationale) <= 2000),
    created_at text not null
);
CREATE TABLE concept_identity_mappings (
    source_concept_id text primary key references concepts(id) on delete restrict,
    canonical_concept_id text not null references concepts(id) on delete restrict,
    merge_event_id text not null references concept_identity_events(id) on delete restrict,
    created_at text not null,
    check(source_concept_id != canonical_concept_id)
);
CREATE TABLE concept_identity_relation_impacts (
    event_id text not null references concept_identity_events(id) on delete restrict,
    relation_assertion_id text not null references relation_assertions(id) on delete restrict,
    endpoint_role text not null check(endpoint_role in ('subject', 'object')),
    original_concept_id text not null,
    resolved_concept_id text not null,
    primary key(event_id, relation_assertion_id, endpoint_role)
);
CREATE TABLE reference_records (
    id text primary key,
    citing_paper_id text not null references bibliographic_items(id) on delete cascade,
    source_anchor_id text not null references source_anchors(id) on delete restrict,
    raw_text text not null check(length(trim(raw_text)) between 1 and 8000),
    fields_json text not null default '[]' check(json_valid(fields_json)),
    parse_state text not null check(parse_state in ('unparsed', 'parsed', 'failed')),
    identity_state text not null check(identity_state in (
        'unverified', 'matched_existing', 'verified_external', 'ambiguous', 'not_found'
    )),
    matched_item_id text references bibliographic_items(id) on delete set null,
    semantic_state text not null check(semantic_state in ('unreviewed', 'reviewed')),
    usage_kind text check(usage_kind is null or usage_kind in (
        'mentions', 'uses_method', 'supports', 'opposes', 'extends', 'background'
    )),
    usage_summary text not null default '' check(length(usage_summary) <= 4000),
    usage_anchor_id text references source_anchors(id) on delete restrict,
    provenance_kind text not null check(provenance_kind in (
        'human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit'
    )),
    current_revision integer not null check(current_revision >= 1),
    created_at text not null,
    updated_at text not null,
    check(
        (identity_state = 'matched_existing' and matched_item_id is not null)
        or identity_state != 'matched_existing'
    ),
    check(
        (semantic_state = 'reviewed' and usage_kind is not null
         and length(trim(usage_summary)) > 0 and usage_anchor_id is not null)
        or
        (semantic_state = 'unreviewed' and usage_kind is null
         and length(usage_summary) = 0 and usage_anchor_id is null)
    )
);
CREATE TABLE reference_record_revisions (
    id text primary key,
    reference_record_id text not null references reference_records(id) on delete restrict,
    revision integer not null check(revision >= 1),
    snapshot_json text not null check(json_valid(snapshot_json)),
    editor_kind text not null check(editor_kind in ('human', 'ai_review')),
    change_reason text not null check(length(change_reason) between 1 and 120),
    created_at text not null,
    unique(reference_record_id, revision)
);
CREATE TABLE evidence_matrices (
    id text primary key,
    project_id text not null references research_projects(id) on delete cascade,
    title text not null check(length(trim(title)) between 1 and 240),
    paper_ids_json text not null check(json_valid(paper_ids_json)),
    dimensions_json text not null check(json_valid(dimensions_json)),
    current_revision integer not null check(current_revision >= 1),
    created_at text not null,
    updated_at text not null
);
CREATE TABLE evidence_matrix_revisions (
    id text primary key,
    matrix_id text not null references evidence_matrices(id) on delete restrict,
    revision integer not null check(revision >= 1),
    snapshot_json text not null check(json_valid(snapshot_json)),
    editor_kind text not null check(editor_kind in ('human', 'ai_review')),
    change_reason text not null check(length(change_reason) between 1 and 120),
    created_at text not null,
    unique(matrix_id, revision)
);
CREATE TABLE evidence_matrix_cells (
    id text primary key,
    matrix_id text not null references evidence_matrices(id) on delete cascade,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    dimension_id text not null check(length(dimension_id) between 1 and 80),
    coverage_state text not null check(coverage_state in (
        'unreviewed', 'not_found', 'populated'
    )),
    coverage_note text not null default '' check(length(coverage_note) <= 2000),
    statements_json text not null default '[]' check(json_valid(statements_json)),
    provenance_kind text not null check(provenance_kind in (
        'human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit'
    )),
    current_revision integer not null check(current_revision >= 1),
    created_at text not null,
    updated_at text not null,
    unique(matrix_id, paper_id, dimension_id)
);
CREATE TABLE evidence_matrix_cell_revisions (
    id text primary key,
    cell_id text not null references evidence_matrix_cells(id) on delete restrict,
    revision integer not null check(revision >= 1),
    snapshot_json text not null check(json_valid(snapshot_json)),
    editor_kind text not null check(editor_kind in ('human', 'ai_review')),
    change_reason text not null check(length(change_reason) between 1 and 120),
    created_at text not null,
    unique(cell_id, revision)
);
CREATE TABLE derived_research_views (
    id text primary key,
    project_id text not null references research_projects(id) on delete cascade,
    view_kind text not null check(view_kind in (
        'taxonomy', 'historical_context', 'gap_hypothesis', 'innovation_hypothesis'
    )),
    title text not null check(length(trim(title)) between 1 and 240),
    scope_note text not null default '' check(length(scope_note) <= 4000),
    inputs_json text not null check(json_valid(inputs_json)),
    items_json text not null check(json_valid(items_json)),
    review_state text not null check(review_state in (
        'unreviewed', 'accepted', 'rejected', 'deferred'
    )),
    provenance_kind text not null check(provenance_kind in (
        'human_original', 'ai_suggestion', 'ai_accepted_after_edit'
    )),
    provider_id text,
    model_id text,
    generated_at text not null,
    current_revision integer not null check(current_revision >= 1),
    created_at text not null,
    updated_at text not null
);
CREATE TABLE derived_research_view_revisions (
    id text primary key,
    view_id text not null references derived_research_views(id) on delete restrict,
    revision integer not null check(revision >= 1),
    snapshot_json text not null check(json_valid(snapshot_json)),
    editor_kind text not null check(editor_kind in ('human', 'ai')),
    change_reason text not null check(length(change_reason) between 1 and 120),
    created_at text not null,
    unique(view_id, revision)
);
CREATE TABLE "ai_evidence_bundles" (
    id text primary key,
    run_id text not null unique references "ai_runs"(id) on delete restrict,
    scope_hash text not null check(length(scope_hash) = 64),
    retrieval_config_version text not null,
    validation_status text not null check(validation_status in ('valid', 'partial', 'invalid')),
    created_at text not null
);
CREATE TABLE "ai_candidate_revisions" (
    id text primary key,
    candidate_id text not null references "ai_candidates"(id) on delete restrict,
    revision integer not null check(revision >= 1),
    payload_json text not null check(json_valid(payload_json)),
    payload_hash text not null check(length(payload_hash) = 64),
    editor_kind text not null check(editor_kind in ('ai', 'human', 'ai_retry')),
    source_run_id text unique references "ai_runs"(id) on delete restrict,
    parent_revision integer check(parent_revision is null or parent_revision >= 1),
    change_reason text not null default '',
    created_at text not null,
    unique(candidate_id, revision),
    check(
        (revision = 1 and editor_kind = 'ai' and source_run_id is not null
         and parent_revision is null)
        or (revision > 1 and editor_kind = 'human' and source_run_id is null
            and parent_revision = revision - 1)
        or (revision > 1 and editor_kind = 'ai_retry' and source_run_id is not null
            and parent_revision = revision - 1)
    )
);
CREATE TABLE "ai_evidence_inspections" (
    id text primary key,
    candidate_id text not null references "ai_candidates"(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    evidence_item_id text not null references "ai_evidence_items"(id) on delete restrict,
    viewed_at text not null,
    unique(candidate_id, candidate_revision, evidence_item_id),
    foreign key(candidate_id, candidate_revision)
        references "ai_candidate_revisions"(candidate_id, revision) on delete restrict
);
CREATE TABLE "ai_overview_retry_runs" (
    run_id text primary key references "ai_runs"(id) on delete restrict,
    candidate_id text not null references "ai_candidates"(id) on delete restrict,
    base_revision integer not null check(base_revision >= 1),
    target_fields_json text not null check(
        json_valid(target_fields_json) and json_type(target_fields_json) = 'array'
        and json_array_length(target_fields_json) between 1 and 9
    ),
    created_at text not null,
    foreign key(candidate_id, base_revision)
        references "ai_candidate_revisions"(candidate_id, revision) on delete restrict
);
CREATE TABLE "ai_overview_profile_runs" (
    run_id text primary key references "ai_runs"(id) on delete restrict,
    paper_id text not null,
    selection_revision integer not null check(selection_revision >= 1),
    profile_refs_json text not null check(
        json_valid(profile_refs_json) and json_type(profile_refs_json) = 'array'
        and json_array_length(profile_refs_json) between 1 and 3
    ),
    field_kinds_json text not null check(
        json_valid(field_kinds_json) and json_type(field_kinds_json) = 'array'
        and json_array_length(field_kinds_json) between 1 and 9
    ),
    created_at text not null
);
CREATE TABLE "ai_attention_feedback" (
    id text primary key,
    candidate_id text not null references "ai_candidates"(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    suggestion_id text not null check(length(suggestion_id) between 1 and 80),
    feedback_kind text not null check(feedback_kind in ('useful', 'not_useful', 'dismissed')),
    note text not null default '' check(length(note) <= 1000),
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    created_at text not null,
    foreign key(candidate_id, candidate_revision)
        references "ai_candidate_revisions"(candidate_id, revision) on delete restrict
);
CREATE TABLE "ai_suggestion_run_contexts" (
    run_id text primary key references "ai_runs"(id) on delete restrict,
    candidate_kind text not null check(candidate_kind in (
        'concept_suggestion_v1', 'definition_suggestion_v1',
        'relation_suggestion_v1', 'attention_suggestion_v1'
    )),
    created_at text not null
);
CREATE TABLE "ai_suggestion_item_decisions" (
    id text primary key,
    candidate_id text not null references "ai_candidates"(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    suggestion_id text not null check(length(suggestion_id) between 1 and 80),
    action text not null check(action in (
        'accept_unchanged', 'accept_after_edit', 'reject', 'defer', 'request_more_evidence'
    )),
    resolution_kind text not null check(resolution_kind in (
        'none', 'create_concept', 'link_concept', 'unresolved',
        'attach_definition', 'assert_relation'
    )),
    rationale text not null default '' check(length(rationale) <= 2000),
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    request_hash text not null check(length(request_hash) = 64),
    target_object_kind text check(target_object_kind is null or target_object_kind in (
        'concept', 'term_usage', 'definition_claim', 'relation_assertion'
    )),
    target_object_id text,
    target_object_revision integer check(target_object_revision is null or target_object_revision >= 1),
    created_at text not null,
    foreign key(candidate_id, candidate_revision)
        references "ai_candidate_revisions"(candidate_id, revision) on delete restrict,
    check(
        (action in ('accept_unchanged', 'accept_after_edit') and resolution_kind != 'none'
         and target_object_kind is not null and target_object_id is not null
         and target_object_revision is not null)
        or (action not in ('accept_unchanged', 'accept_after_edit')
            and resolution_kind = 'none' and target_object_kind is null
            and target_object_id is null and target_object_revision is null)
    ),
    check(resolution_kind not in ('create_concept', 'link_concept') or target_object_kind = 'concept'),
    check(resolution_kind != 'unresolved' or target_object_kind = 'term_usage'),
    check(resolution_kind != 'attach_definition' or target_object_kind = 'definition_claim'),
    check(resolution_kind != 'assert_relation' or target_object_kind = 'relation_assertion')
);
CREATE TABLE ai_matrix_synthesis_run_contexts (
    run_id text primary key references ai_runs(id) on delete restrict,
    project_id text not null references research_projects(id) on delete restrict,
    matrix_id text not null,
    matrix_revision integer not null check(matrix_revision >= 1),
    view_kind text not null check(view_kind in (
        'taxonomy', 'historical_context', 'gap_hypothesis', 'innovation_hypothesis'
    )),
    title text not null check(length(trim(title)) between 1 and 240),
    scope_note text not null check(length(trim(scope_note)) between 1 and 4000),
    created_at text not null,
    foreign key(matrix_id, matrix_revision)
        references evidence_matrix_revisions(matrix_id, revision) on delete restrict
);
CREATE TABLE ai_matrix_synthesis_input_cells (
    run_id text not null references ai_matrix_synthesis_run_contexts(run_id) on delete restrict,
    ordinal integer not null check(ordinal between 0 and 19),
    cell_id text not null,
    cell_revision integer not null check(cell_revision >= 1),
    selection_reason text not null check(length(selection_reason) <= 500),
    created_at text not null,
    primary key(run_id, ordinal),
    unique(run_id, cell_id),
    foreign key(cell_id, cell_revision)
        references evidence_matrix_cell_revisions(cell_id, revision) on delete restrict
);
CREATE TABLE ai_citation_assessments (
    id text primary key,
    candidate_id text not null references ai_candidates(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    statement_id text not null check(length(statement_id) between 1 and 160),
    evidence_item_id text not null references ai_evidence_items(id) on delete restrict,
    assessment_revision integer not null check(assessment_revision >= 1),
    semantic_relation text not null check(semantic_relation in (
        'supports', 'partially_supports', 'context_only', 'opposes',
        'unsupported', 'uncertain'
    )),
    rationale text not null default '' check(length(rationale) <= 2000),
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    request_hash text not null check(length(request_hash) = 64),
    assessed_at text not null,
    unique(
        candidate_id, candidate_revision, statement_id,
        evidence_item_id, assessment_revision
    ),
    foreign key(candidate_id, candidate_revision)
        references ai_candidate_revisions(candidate_id, revision) on delete restrict
);
CREATE TABLE "reading_states" (
    attachment_id text primary key references attachments(id) on delete cascade,
    item_id text not null references bibliographic_items(id) on delete cascade,
    page_index integer not null default 0 check(page_index >= 0),
    zoom real not null default 1 check(zoom > 0),
    updated_at text not null
, view_state_json text
check (
    view_state_json is null
    or (
        json_valid(view_state_json)
        and json_extract(view_state_json, '$.schemaVersion') = 2
        and json_type(view_state_json, '$.pageIndex') = 'integer'
        and json_extract(view_state_json, '$.pageIndex') >= 0
    )
));
CREATE TABLE llm_provider_configs (
    provider_id text primary key,
    enabled integer not null default 0 check(enabled in (0, 1)),
    base_url text not null default '',
    timeout_ms integer not null default 60000 check(timeout_ms between 1000 and 300000),
    updated_at text not null
);
CREATE TABLE llm_model_routes (
    route_kind text not null check(route_kind in ('default', 'use_case')),
    route_id text not null,
    model_kind text not null check(model_kind in ('text', 'embedding', 'vision')),
    provider_id text not null references llm_provider_configs(provider_id) on delete restrict,
    model_id text not null check(length(trim(model_id)) between 1 and 240),
    updated_at text not null, reasoning_effort text,
    primary key(route_kind, route_id)
);
CREATE TABLE ai_overview_confirmation_batches (
    id text primary key,
    candidate_id text not null references ai_candidates(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    scope_kind text not null check(scope_kind in ('field', 'block', 'paper')),
    paper_id text not null references bibliographic_items(id) on delete restrict,
    project_id text references research_projects(id) on delete restrict,
    previous_candidate_review_state text not null check(previous_candidate_review_state in (
        'unreviewed', 'edited', 'deferred', 'needs_more_evidence',
        'accepted_unchanged', 'accepted_after_edit', 'rejected'
    )),
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    created_at text not null,
    foreign key(candidate_id, candidate_revision)
        references ai_candidate_revisions(candidate_id, revision) on delete restrict
);
CREATE TABLE ai_overview_confirmation_undos (
    id text primary key,
    batch_id text not null unique references ai_overview_confirmation_batches(id) on delete restrict,
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    created_at text not null
);
CREATE TABLE ai_paper_review_confirmation_batches (
    id text primary key,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    project_id text references research_projects(id) on delete restrict,
    request_json text not null check(json_valid(request_json)),
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    created_at text not null
);
CREATE TABLE ai_paper_review_metadata_confirmations (
    id text primary key,
    batch_id text not null references ai_paper_review_confirmation_batches(id) on delete restrict,
    field_name text not null,
    previous_confirmed_by_user integer not null check(previous_confirmed_by_user in (0, 1)),
    previous_updated_at text not null,
    applied_updated_at text not null,
    created_at text not null,
    unique(batch_id, field_name)
);
CREATE TABLE ai_paper_review_overview_batch_links (
    batch_id text not null references ai_paper_review_confirmation_batches(id) on delete restrict,
    overview_batch_id text not null unique references ai_overview_confirmation_batches(id) on delete restrict,
    created_at text not null,
    primary key(batch_id, overview_batch_id)
);
CREATE TABLE ai_paper_review_metadata_confirmation_undos (
    id text primary key,
    confirmation_id text not null unique references ai_paper_review_metadata_confirmations(id) on delete restrict,
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    created_at text not null
);
CREATE TABLE ai_paper_review_confirmation_undos (
    id text primary key,
    batch_id text not null unique references ai_paper_review_confirmation_batches(id) on delete restrict,
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    created_at text not null
);
CREATE TABLE "bibliographic_items" (
    id text primary key,
    item_type text not null check(item_type in (
        'journalArticle', 'magazineArticle', 'newspaperArticle', 'conferencePaper',
        'book', 'bookSection', 'preprint', 'manuscript', 'thesis', 'report',
        'dataset', 'computerProgram', 'webpage', 'standard', 'patent', 'document'
    )),
    title text not null default '',
    abstract_text text not null default '',
    issued_year integer,
    container_title text not null default '',
    volume text not null default '',
    issue text not null default '',
    pages text not null default '',
    url text not null default '',
    language text not null default '',
    bibtex_key text not null default '',
    raw_bibtex text,
    reading_status text not null default 'unread'
        check(reading_status in ('unread', 'reading', 'read')),
    archived_at text,
    created_at text not null,
    updated_at text not null,
    trashed_at text
, conference_name text not null default '', proceedings_title text not null default '', place text not null default '');
CREATE TABLE paper_ai_reading_sessions (
    id text primary key,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    attachment_ids_json text not null check(json_valid(attachment_ids_json)),
    parse_run_ids_json text not null check(json_valid(parse_run_ids_json)),
    provider_id text not null references llm_provider_configs(provider_id) on delete restrict,
    model_id text not null check(length(trim(model_id)) between 1 and 240),
    title text not null default '',
    status text not null check(status in ('active', 'failed', 'archived')),
    created_at text not null,
    updated_at text not null
, reasoning_effort text, context_snapshot_id text references paper_context_snapshots(id) on delete restrict, bootstrap_kind text not null default 'fresh_paper'
        check(bootstrap_kind in ('fresh_paper', 'structured_history')), source_workflow_id text
        references paper_analysis_workflows(id) on delete restrict, source_workflow_revision integer
        check(source_workflow_revision is null or source_workflow_revision >= 1), bootstrap_messages_json text not null default '[]'
        check(json_valid(bootstrap_messages_json)
            and json_type(bootstrap_messages_json) = 'array'), bootstrap_hash text
        check(bootstrap_hash is null or length(bootstrap_hash) = 64)
        check(
            (bootstrap_kind = 'fresh_paper'
                and source_workflow_id is null
                and source_workflow_revision is null)
            or
            (bootstrap_kind = 'structured_history'
                and source_workflow_id is not null
                and source_workflow_revision is not null
                and bootstrap_hash is not null)
        ), concept_retrieval_default integer not null default 0
        check(concept_retrieval_default in (0, 1)));
CREATE TABLE paper_ai_reading_turn_context_items (
    id text primary key,
    turn_id text not null references paper_ai_reading_turns(id) on delete restrict,
    context_item_id text not null,
    paper_id text not null,
    attachment_id text not null,
    content_sha256 text not null check(length(content_sha256) = 64),
    parse_run_id text not null references docling_parse_runs(id) on delete restrict,
    raw_ref text not null,
    item_kind text not null,
    page_index integer check(page_index is null or page_index >= 0),
    regions_json text not null check(json_valid(regions_json)),
    charspan_json text check(charspan_json is null or json_valid(charspan_json)),
    source_text_hash text check(source_text_hash is null or length(source_text_hash) = 64),
    image_content_sha256 text references content_objects(sha256) on delete restrict,
    created_at text not null,
    unique(turn_id, context_item_id)
);
CREATE TABLE ai_docling_evidence_context_items (
    evidence_item_id text primary key references ai_evidence_items(id) on delete cascade,
    context_item_id text not null check(length(context_item_id) between 1 and 80),
    parse_run_id text not null references docling_parse_runs(id) on delete restrict,
    raw_ref text not null,
    item_kind text not null,
    label text,
    regions_json text not null,
    charspan_json text,
    source_text_hash text,
    image_content_sha256 text references content_objects(sha256) on delete restrict,
    created_at text not null
);
CREATE TABLE ai_candidate_summary_versions (
    id text primary key,
    candidate_id text not null references ai_candidates(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    version integer not null check(version >= 1),
    summary_text text not null check(length(trim(summary_text)) between 1 and 1200),
    source_kind text not null check(source_kind in ('local_extractive', 'ai_generated', 'human')),
    is_selected integer not null default 0 check(is_selected in (0, 1)),
    idempotency_key text not null check(length(trim(idempotency_key)) between 1 and 200),
    created_at text not null,
    discarded_at text,
    foreign key(candidate_id, candidate_revision)
        references ai_candidate_revisions(candidate_id, revision) on delete restrict,
    unique(candidate_id, candidate_revision, version),
    unique(candidate_id, idempotency_key),
    check(discarded_at is null or is_selected = 0)
);
CREATE TABLE "paper_ai_reading_turns" (
    id text primary key,
    session_id text not null references paper_ai_reading_sessions(id) on delete restrict,
    ordinal integer not null check(ordinal >= 0),
    user_message text not null check(length(trim(user_message)) > 0),
    assistant_message text not null default '',
    provider_id text not null,
    model_id text not null,
    status text not null check(status in ('running', 'succeeded', 'failed', 'canceled')),
    input_hash text check(input_hash is null or length(input_hash) = 64),
    output_hash text check(output_hash is null or length(output_hash) = 64),
    input_tokens integer check(input_tokens is null or input_tokens >= 0),
    output_tokens integer check(output_tokens is null or output_tokens >= 0),
    error_code text,
    error_message text,
    created_at text not null,
    finished_at text,
    raw_request_json text check(raw_request_json is null or json_valid(raw_request_json)),
    raw_response_json text check(raw_response_json is null or json_valid(raw_response_json)),
    reasoning_effort text,
    context_window_tokens integer
        check(context_window_tokens is null or context_window_tokens > 0),
    context_window_source text
        check(context_window_source is null or context_window_source in (
            'provider_runtime', 'provider_catalog', 'models_dev'
        )), messages_json text not null default '[]'
        check(json_valid(messages_json) and json_type(messages_json) = 'array'), concept_retrieval_enabled integer not null default 0
        check(concept_retrieval_enabled in (0, 1)), concept_retrieval_trace_id text
        references concept_retrieval_traces(id) on delete restrict,
    unique(session_id, ordinal)
);
CREATE TABLE docling_settings (
    id integer primary key check(id = 1),
    enabled integer not null default 1 check(enabled in (0, 1)),
    conda_environment text not null default 'research'
        check(length(trim(conda_environment)) between 1 and 200),
    default_port integer not null default 5001 check(default_port between 1 and 65535),
    fallback_start_port integer not null default 5010 check(fallback_start_port between 1 and 65535),
    fallback_end_port integer not null default 5099 check(fallback_end_port between 1 and 65535),
    idle_shutdown_ms integer not null default 1200000 check(idle_shutdown_ms between 60000 and 86400000),
    request_timeout_ms integer not null default 300000 check(request_timeout_ms between 10000 and 3600000),
    updated_at text not null
, model_manifest_url text not null
    default 'http://127.0.0.1:4174/models/docling/latest.json');
CREATE TABLE embedding_spaces (
    id text primary key check(length(id) between 1 and 160),
    provider_id text not null check(length(trim(provider_id)) between 1 and 120),
    region text not null default '' check(length(region) <= 120),
    model_id text not null check(length(trim(model_id)) between 1 and 240),
    model_revision text not null check(length(trim(model_revision)) between 1 and 240),
    dimension integer not null check(dimension between 1 and 65536),
    scalar_type text not null check(scalar_type = 'float32'),
    distance_metric text not null check(distance_metric = 'cosine'),
    normalization text not null check(normalization in ('l2', 'none')),
    document_input_role text not null check(length(trim(document_input_role)) between 1 and 120),
    query_input_role text not null check(length(trim(query_input_role)) between 1 and 120),
    instruction_set_version text not null check(length(trim(instruction_set_version)) between 1 and 120),
    created_at text not null,
    retired_at text,
    unique(
        provider_id, region, model_id, model_revision, dimension, scalar_type,
        distance_metric, normalization, document_input_role, query_input_role,
        instruction_set_version
    )
);
CREATE TABLE embedding_index_generations (
    id text primary key check(length(id) between 1 and 160),
    namespace text not null check(namespace in (
        'accepted_concepts', 'candidate_staging', 'definition_claims', 'source_passages'
    )),
    embedding_space_id text not null references embedding_spaces(id) on delete restrict,
    backend_kind text not null check(backend_kind = 'lancedb'),
    generation integer not null check(generation >= 1),
    status text not null check(status in (
        'building', 'ready', 'active', 'superseded', 'failed'
    )),
    relative_database_path text not null check(
        length(trim(relative_database_path)) between 1 and 500
        and instr(relative_database_path, '..') = 0
    ),
    lance_table text not null check(lance_table in (
        'accepted_concepts', 'candidate_staging', 'definition_claims', 'source_passages'
    )),
    lance_dataset_version integer check(lance_dataset_version is null or lance_dataset_version >= 1),
    source_high_watermark integer not null default 0 check(source_high_watermark >= 0),
    index_kind text not null check(index_kind in ('exact', 'ivf_flat', 'ivf_pq', 'ivf_hnsw')),
    config_json text not null check(json_valid(config_json) and json_type(config_json) = 'object'),
    member_count integer not null default 0 check(member_count >= 0),
    created_at text not null,
    activated_at text,
    superseded_at text,
    unique(namespace, embedding_space_id, generation),
    check(status != 'active' or activated_at is not null),
    check(status != 'superseded' or superseded_at is not null)
);
CREATE TABLE embedding_reconciliation_runs (
    id text primary key check(length(id) between 1 and 160),
    index_generation_id text references embedding_index_generations(id) on delete restrict,
    status text not null check(status in ('running', 'succeeded', 'failed', 'canceled', 'interrupted')),
    checked_count integer not null default 0 check(checked_count >= 0),
    missing_count integer not null default 0 check(missing_count >= 0),
    orphan_count integer not null default 0 check(orphan_count >= 0),
    repaired_count integer not null default 0 check(repaired_count >= 0),
    error_code text check(error_code is null or length(error_code) <= 120),
    started_at text not null,
    finished_at text
);
CREATE TABLE embedding_generation_leases (
    id text primary key check(length(id) between 1 and 160),
    index_generation_id text not null references embedding_index_generations(id) on delete cascade,
    owner_kind text not null check(owner_kind in ('query', 'worker', 'algorithm', 'maintenance')),
    owner_id text not null check(length(owner_id) between 1 and 200),
    expires_at text not null,
    created_at text not null,
    unique(index_generation_id, owner_kind, owner_id)
);
CREATE TABLE semantic_representations (
    id text primary key check(length(id) between 1 and 160),
    subject_kind text not null check(subject_kind in (
        'concept', 'definition_claim', 'paper_concept_assertion',
        'source_anchor', 'context_item', 'concept_candidate'
    )),
    subject_id text not null check(length(trim(subject_id)) between 1 and 200),
    subject_revision integer not null check(subject_revision >= 1),
    representation_kind text not null check(representation_kind in (
        'concept_identity', 'definition_claim', 'paper_concept_assertion',
        'source_passage', 'concept_candidate'
    )),
    namespace text not null check(namespace in (
        'accepted_concepts', 'candidate_staging', 'definition_claims', 'source_passages'
    )),
    language text not null default '' check(length(language) <= 32),
    render_version text not null check(length(trim(render_version)) between 1 and 120),
    rendered_text text not null check(length(trim(rendered_text)) between 1 and 32000),
    input_sha256 text not null check(length(input_sha256) = 64),
    created_at text not null,
    unique(subject_kind, subject_id, subject_revision, representation_kind, language, render_version)
);
CREATE TABLE embedding_records (
    id text primary key check(length(id) between 1 and 160),
    representation_id text not null references semantic_representations(id) on delete restrict,
    embedding_space_id text not null references embedding_spaces(id) on delete restrict,
    index_generation_id text not null references embedding_index_generations(id) on delete restrict,
    lance_table text not null check(lance_table in (
        'accepted_concepts', 'candidate_staging', 'definition_claims', 'source_passages'
    )),
    lance_row_id text not null check(length(lance_row_id) between 1 and 160),
    lance_dataset_version integer check(lance_dataset_version is null or lance_dataset_version >= 1),
    vector_encoding text not null check(vector_encoding = 'float32'),
    vector_norm real check(vector_norm is null or vector_norm >= 0),
    generation_run_id text references ai_runs(id) on delete restrict,
    status text not null check(status in (
        'queued', 'running', 'ready', 'failed', 'stale', 'tombstoned'
    )),
    error_code text check(error_code is null or length(error_code) <= 120),
    created_at text not null,
    updated_at text not null,
    stale_at text,
    unique(representation_id, embedding_space_id, index_generation_id),
    unique(index_generation_id, lance_row_id),
    check(status != 'ready' or (
        lance_dataset_version is not null and vector_norm is not null
    )),
    check(status not in ('stale', 'tombstoned') or stale_at is not null)
);
CREATE TABLE embedding_outbox_jobs (
    id text primary key check(length(id) between 1 and 160),
    embedding_record_id text not null references embedding_records(id) on delete restrict,
    attempt integer not null check(attempt >= 1),
    status text not null check(status in (
        'queued', 'running', 'succeeded', 'failed', 'canceled', 'interrupted'
    )),
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 240),
    lease_owner text,
    lease_expires_at text,
    error_code text check(error_code is null or length(error_code) <= 120),
    created_at text not null,
    started_at text,
    finished_at text,
    unique(embedding_record_id, attempt),
    check(
        (status = 'running' and lease_owner is not null and lease_expires_at is not null)
        or status != 'running'
    )
);
CREATE TABLE paper_context_snapshots (
    id text primary key,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    context_hash text not null unique check(length(context_hash) = 64),
    context_schema_version integer not null check(context_schema_version >= 1),
    created_at text not null
);
CREATE TABLE paper_context_attachments (
    snapshot_id text not null references paper_context_snapshots(id) on delete restrict,
    ordinal integer not null check(ordinal >= 0),
    attachment_id text not null references attachments(id) on delete restrict,
    content_sha256 text not null check(length(content_sha256) = 64),
    parse_run_id text not null references docling_parse_runs(id) on delete restrict,
    primary key(snapshot_id, ordinal),
    unique(snapshot_id, attachment_id)
);
CREATE TABLE paper_context_items (
    snapshot_id text not null references paper_context_snapshots(id) on delete restrict,
    context_item_id text not null check(length(context_item_id) between 1 and 80),
    attachment_id text not null references attachments(id) on delete restrict,
    content_sha256 text not null check(length(content_sha256) = 64),
    parse_run_id text not null references docling_parse_runs(id) on delete restrict,
    raw_ref text not null,
    item_kind text not null check(item_kind in (
        'text', 'table', 'picture', 'group', 'key_value', 'form', 'field', 'field_region'
    )),
    label text,
    page_index integer check(page_index is null or page_index >= 0),
    regions_json text not null check(json_valid(regions_json) and json_type(regions_json) = 'array'),
    charspan_json text check(
        charspan_json is null or (json_valid(charspan_json) and json_type(charspan_json) = 'array')
    ),
    source_text_hash text check(source_text_hash is null or length(source_text_hash) = 64),
    text_content text,
    table_json text check(table_json is null or json_valid(table_json)),
    image_content_sha256 text references content_objects(sha256) on delete restrict,
    created_at text not null,
    primary key(snapshot_id, context_item_id)
);
CREATE TABLE paper_analysis_workflows (
    id text primary key,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    context_snapshot_id text not null references paper_context_snapshots(id) on delete restrict,
    status text not null check(status in (
        'preparing', 'overview_running', 'overview_ready', 'concepts_running',
        'needs_review', 'partial', 'failed', 'canceled', 'superseded'
    )),
    provider_id text not null references ai_provider_settings(provider_id) on delete restrict,
    model_id text not null check(length(trim(model_id)) between 1 and 240),
    reasoning_effort text,
    prompt_set_version text not null,
    active_turn_kind text check(active_turn_kind is null or active_turn_kind in (
        'paper_overview', 'paper_concept_map'
    )),
    revision integer not null default 1 check(revision >= 1),
    supersedes_workflow_id text references paper_analysis_workflows(id) on delete restrict,
    created_at text not null,
    updated_at text not null,
    completed_at text
);
CREATE TABLE paper_analysis_turns (
    id text primary key,
    workflow_id text not null references paper_analysis_workflows(id) on delete restrict,
    ordinal integer not null check(ordinal in (0, 1)),
    turn_kind text not null check(turn_kind in ('paper_overview', 'paper_concept_map')),
    status text not null check(status in (
        'queued', 'running', 'succeeded', 'failed', 'canceled', 'interrupted'
    )),
    candidate_id text references ai_candidates(id) on delete restrict,
    created_at text not null,
    finished_at text,
    unique(workflow_id, ordinal),
    unique(workflow_id, turn_kind),
    check(
        (ordinal = 0 and turn_kind = 'paper_overview')
        or (ordinal = 1 and turn_kind = 'paper_concept_map')
    )
);
CREATE TABLE paper_analysis_turn_attempts (
    id text primary key,
    turn_id text not null references paper_analysis_turns(id) on delete restrict,
    attempt integer not null check(attempt >= 1),
    status text not null check(status in (
        'queued', 'running', 'succeeded', 'failed', 'canceled', 'interrupted'
    )),
    normalized_messages_json text not null
        check(json_valid(normalized_messages_json) and json_type(normalized_messages_json) = 'array'),
    provider_id text not null references ai_provider_settings(provider_id) on delete restrict,
    model_id text not null check(length(trim(model_id)) between 1 and 240),
    reasoning_effort text,
    ai_run_id text references ai_runs(id) on delete restrict,
    candidate_id text references ai_candidates(id) on delete restrict,
    input_hash text check(input_hash is null or length(input_hash) = 64),
    output_hash text check(output_hash is null or length(output_hash) = 64),
    input_tokens integer check(input_tokens is null or input_tokens >= 0),
    output_tokens integer check(output_tokens is null or output_tokens >= 0),
    error_code text,
    error_message text,
    created_at text not null,
    started_at text,
    finished_at text,
    unique(turn_id, attempt)
);
CREATE TABLE "relation_assertions" (
    id text primary key,
    project_id text references research_projects(id) on delete set null,
    subject_kind text not null check(subject_kind in (
        'concept', 'definition_claim', 'reading_unit', 'paper', 'note_page'
    )),
    subject_id text not null,
    subject_label_snapshot text not null check(length(subject_label_snapshot) between 1 and 1000),
    predicate_kind text not null check(predicate_kind in (
        'broader_than', 'narrower_than', 'competes_with', 'historically_derived_from',
        'approximately_corresponds_to', 'defines', 'discusses', 'supports', 'opposes',
        'related_to', 'depends_on', 'builds_on', 'extends', 'redefines',
        'contrasts_with', 'part_of'
    )),
    object_kind text not null check(object_kind in (
        'concept', 'definition_claim', 'reading_unit', 'paper', 'note_page'
    )),
    object_id text not null,
    object_label_snapshot text not null check(length(object_label_snapshot) between 1 and 1000),
    scope_note text not null default '' check(length(scope_note) <= 4000),
    provenance_kind text not null default 'human_original' check(provenance_kind in (
        'human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit'
    )),
    epistemic_role text not null default 'assertion' check(epistemic_role = 'assertion'),
    revision integer not null default 1 check(revision >= 1),
    created_at text not null,
    updated_at text not null,
    check(subject_kind != object_kind or subject_id != object_id)
);
CREATE TABLE paper_concept_assertions (
    id text primary key,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    concept_id text references concepts(id) on delete restrict,
    term_usage_id text references term_usages(id) on delete restrict,
    current_revision integer not null default 1 check(current_revision >= 1),
    created_at text not null,
    updated_at text not null,
    check((concept_id is not null) != (term_usage_id is not null))
);
CREATE TABLE paper_concept_assertion_revisions (
    id text primary key,
    assertion_id text not null references paper_concept_assertions(id) on delete restrict,
    revision integer not null check(revision >= 1),
    paper_function text not null check(paper_function in ('foundational', 'prerequisite', 'focal')),
    novelty_status text not null check(novelty_status in (
        'pre_existing', 'adapted_by_paper', 'introduced_by_paper', 'unclear'
    )),
    explanation_status text not null check(explanation_status in (
        'explained_in_paper', 'mentioned_only', 'insufficient_evidence'
    )),
    explanation text not null check(length(explanation) <= 4000),
    role_rationale text not null check(length(trim(role_rationale)) between 1 and 2000),
    novelty_rationale text not null check(length(novelty_rationale) <= 2000),
    source_candidate_id text not null references ai_candidates(id) on delete restrict,
    source_candidate_revision integer not null check(source_candidate_revision >= 1),
    source_local_concept_id text not null check(length(source_local_concept_id) between 1 and 80),
    created_at text not null,
    unique(assertion_id, revision),
    unique(source_candidate_id, source_candidate_revision, source_local_concept_id),
    foreign key(source_candidate_id, source_candidate_revision)
        references ai_candidate_revisions(candidate_id, revision) on delete restrict
);
CREATE VIRTUAL TABLE concept_search using fts5(
    concept_id unindexed,
    terms,
    label,
    explanation,
    qualifiers,
    tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE concept_retrieval_traces (
    id text primary key,
    paper_id text references bibliographic_items(id) on delete restrict,
    query_sha256 text not null check(length(query_sha256) = 64),
    embedding_space_id text references embedding_spaces(id) on delete restrict,
    index_generation_id text references embedding_index_generations(id) on delete restrict,
    status text not null check(status in ('previewed', 'sent', 'expired', 'failed')),
    config_json text not null check(json_valid(config_json) and json_type(config_json) = 'object'),
    context_text text not null check(length(context_text) <= 120000),
    context_sha256 text not null check(length(context_sha256) = 64),
    seed_count integer not null check(seed_count >= 0),
    edge_count integer not null check(edge_count >= 0),
    source_count integer not null check(source_count >= 0),
    external_paper_count integer not null check(external_paper_count >= 0),
    error_code text check(error_code is null or length(error_code) <= 120),
    created_at text not null,
    expires_at text not null,
    sent_at text,
    check((embedding_space_id is null) = (index_generation_id is null)),
    check(status != 'sent' or sent_at is not null)
);
CREATE TABLE concept_retrieval_trace_seeds (
    trace_id text not null references concept_retrieval_traces(id) on delete cascade,
    concept_id text not null references concepts(id) on delete restrict,
    concept_revision integer not null check(concept_revision >= 1),
    label text not null,
    preferred_term text not null,
    matched_by_json text not null check(json_valid(matched_by_json) and json_type(matched_by_json) = 'array'),
    ordinal integer not null check(ordinal >= 0),
    lexical_rank integer check(lexical_rank is null or lexical_rank >= 1),
    vector_rank integer check(vector_rank is null or vector_rank >= 1),
    vector_distance real check(vector_distance is null or vector_distance >= 0),
    rrf_score real not null check(rrf_score > 0),
    primary key(trace_id, concept_id),
    unique(trace_id, ordinal),
    check(lexical_rank is not null or vector_rank is not null)
);
CREATE TABLE concept_retrieval_trace_edges (
    trace_id text not null references concept_retrieval_traces(id) on delete cascade,
    relation_assertion_id text not null references relation_assertions(id) on delete restrict,
    relation_revision integer not null check(relation_revision >= 1),
    subject_concept_id text not null references concepts(id) on delete restrict,
    subject_label text not null,
    predicate_kind text not null,
    object_concept_id text not null references concepts(id) on delete restrict,
    object_label text not null,
    hop integer not null check(hop between 1 and 2),
    ordinal integer not null check(ordinal >= 0),
    primary key(trace_id, relation_assertion_id),
    unique(trace_id, ordinal)
);
CREATE TABLE concept_retrieval_trace_sources (
    trace_id text not null references concept_retrieval_traces(id) on delete cascade,
    anchor_id text not null references source_anchors(id) on delete restrict,
    concept_id text not null references concepts(id) on delete restrict,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    source_kind text not null check(source_kind in ('definition_claim', 'term_usage')),
    source_subject_id text not null,
    source_subject_revision integer not null check(source_subject_revision >= 1),
    paper_title text not null,
    concept_label text not null,
    page_index integer not null check(page_index >= 0),
    page_label text,
    quote_exact text not null,
    context_text text not null,
    ordinal integer not null check(ordinal >= 0),
    selected integer not null check(selected in (0, 1)),
    omission_reason text check(omission_reason is null or omission_reason in ('source_limit', 'duplicate_anchor')),
    primary key(trace_id, anchor_id, concept_id, source_kind, source_subject_id),
    unique(trace_id, ordinal),
    check(selected = 1 or omission_reason is not null)
);
CREATE TABLE concept_algorithm_runs (
    id text primary key,
    algorithm_kind text not null check(algorithm_kind in ('concept_evolution', 'shared_foundations')),
    algorithm_id text not null check(length(algorithm_id) between 1 and 120),
    algorithm_version integer not null check(algorithm_version >= 1),
    parameters_json text not null check(json_valid(parameters_json) and json_type(parameters_json) = 'object'),
    parameters_hash text not null check(length(parameters_hash) = 64),
    embedding_space_id text references embedding_spaces(id) on delete restrict,
    index_generation_id text references embedding_index_generations(id) on delete restrict,
    concept_revision_watermark integer not null check(concept_revision_watermark >= 0),
    relation_revision_watermark integer not null check(relation_revision_watermark >= 0),
    paper_scope_json text not null check(json_valid(paper_scope_json) and json_type(paper_scope_json) = 'array'),
    paper_scope_hash text not null check(length(paper_scope_hash) = 64),
    status text not null check(status in ('running', 'succeeded', 'failed', 'canceled', 'stale')),
    result_count integer not null default 0 check(result_count >= 0),
    error_code text check(error_code is null or length(error_code) <= 120),
    created_at text not null,
    started_at text not null,
    finished_at text,
    check((embedding_space_id is null) = (index_generation_id is null)),
    check(status = 'running' or finished_at is not null)
);
CREATE TABLE concept_evolution_results (
    run_id text not null references concept_algorithm_runs(id) on delete cascade,
    ordinal integer not null check(ordinal >= 0),
    concept_id text not null references concepts(id) on delete restrict,
    concept_revision integer not null check(concept_revision >= 1),
    concept_label text not null,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    paper_title text not null,
    issued_year integer,
    assertion_id text not null references paper_concept_assertions(id) on delete restrict,
    assertion_revision integer not null check(assertion_revision >= 1),
    paper_function text not null check(paper_function in ('foundational', 'prerequisite', 'focal')),
    novelty_status text not null check(novelty_status in (
        'pre_existing', 'adapted_by_paper', 'introduced_by_paper', 'unclear'
    )),
    event_kind text not null check(event_kind in ('introduced', 'adapted', 'reused', 'unclear')),
    explanation text not null,
    evidence_anchor_id text references source_anchors(id) on delete restrict,
    primary key(run_id, ordinal),
    unique(run_id, assertion_id, assertion_revision)
);
CREATE TABLE paper_foundation_similarity_results (
    run_id text not null references concept_algorithm_runs(id) on delete cascade,
    ordinal integer not null check(ordinal >= 0),
    left_paper_id text not null references bibliographic_items(id) on delete restrict,
    left_paper_title text not null,
    right_paper_id text not null references bibliographic_items(id) on delete restrict,
    right_paper_title text not null,
    shared_concepts_json text not null check(
        json_valid(shared_concepts_json) and json_type(shared_concepts_json) = 'array'
    ),
    weighted_jaccard real not null check(weighted_jaccard between 0 and 1),
    shared_concept_count integer not null check(shared_concept_count >= 0),
    left_foundation_count integer not null check(left_foundation_count >= 0),
    right_foundation_count integer not null check(right_foundation_count >= 0),
    primary key(run_id, ordinal),
    unique(run_id, left_paper_id, right_paper_id),
    check(left_paper_id < right_paper_id)
);
CREATE TABLE migration_checksums (
    version integer primary key references schema_migrations(version) on delete restrict,
    sha256 text not null check(length(sha256) = 64),
    recorded_at text not null
);
CREATE TABLE collection_state (
    id integer primary key check(id = 1),
    revision integer not null default 0 check(revision >= 0)
);
CREATE TABLE collections (
    id text primary key,
    name text not null check(length(trim(name)) between 1 and 200),
    description text not null default '' check(length(description) <= 4000),
    concept_id text references concepts(id) on delete set null
);
CREATE TABLE collection_relation_types (
    id text primary key,
    name text not null check(length(trim(name)) between 1 and 120),
    inverse_name text not null check(length(trim(inverse_name)) between 1 and 120),
    directed integer not null check(directed in (0, 1)),
    built_in integer not null check(built_in in (0, 1))
);
CREATE TABLE collection_relations (
    id text primary key,
    source_id text not null references collections(id) on delete cascade,
    target_id text not null references collections(id) on delete cascade,
    type_id text not null references collection_relation_types(id) on delete restrict,
    check(source_id <> target_id),
    unique(source_id, target_id, type_id)
);
CREATE TABLE collection_memberships (
    item_id text not null references bibliographic_items(id) on delete cascade,
    collection_id text not null references collections(id) on delete cascade,
    primary key(item_id, collection_id)
);
CREATE TABLE item_relation_assignments (
    item_id text not null references bibliographic_items(id) on delete cascade,
    relation_id text not null references collection_relations(id) on delete cascade,
    primary key(item_id, relation_id)
);
CREATE TABLE agent_conversations (
    id text primary key not null,
    title text not null check (length(trim(title)) between 1 and 180),
    archived integer not null default 0 check (archived in (0, 1)),
    durable_count integer not null default 0 check (durable_count >= 0),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE "agent_journal_records" (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    ordinal integer not null check (ordinal >= 0),
    schema_version integer not null check (schema_version = 1),
    payload_json text not null check (json_valid(payload_json)),
    primary key (conversation_id, ordinal)
);
CREATE TABLE agent_journal_batches (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    batch_id text not null,
    expected_count integer not null check (expected_count >= 0),
    result_count integer not null check (result_count > expected_count),
    payload_hash text not null,
    primary key (conversation_id, batch_id)
);
CREATE TABLE agent_submissions (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    request_id text not null,
    turn_id text not null unique,
    context_snapshot_id text not null unique,
    schema_version integer not null check (schema_version = 1),
    input_json text not null,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    primary key (conversation_id, request_id)
);
CREATE TABLE agent_steering_gates (
    turn_id text primary key references agent_submissions(turn_id) on delete cascade,
    sealed integer not null default 0 check (sealed in (0, 1))
);
CREATE TABLE agent_steering_inputs (
    input_id text primary key,
    turn_id text not null references agent_steering_gates(turn_id) on delete cascade,
    ordinal integer not null check (ordinal >= 0),
    text text not null check (length(cast(text as blob)) between 1 and 65536),
    unique (turn_id, ordinal)
);
CREATE TABLE agent_input_queues (
    conversation_id text primary key references agent_conversations(id) on delete cascade,
    revision integer not null check (revision >= 0),
    snapshot_json text not null check (json_valid(snapshot_json))
);
CREATE TABLE agent_input_queue_receipts (
    request_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    command_json text not null check (json_valid(command_json)),
    result_json text not null check (json_valid(result_json))
);
CREATE TABLE agent_input_queue_identities (
    input_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade
);
CREATE TABLE agent_input_queue_admissions (
    input_id text primary key references agent_input_queue_identities(input_id) on delete cascade,
    conversation_id text not null,
    request_id text not null,
    expected_revision integer not null check (expected_revision >= 0),
    result_json text not null check (json_valid(result_json)),
    unique (conversation_id, request_id),
    foreign key (conversation_id, request_id)
        references agent_submissions(conversation_id, request_id) on delete cascade
);
CREATE TABLE agent_input_queue_previews (
    input_id text primary key references agent_input_queue_identities(input_id) on delete cascade,
    conversation_id text not null,
    request_id text not null,
    expected_revision integer not null check (expected_revision >= 0),
    result_json text not null check (json_valid(result_json)),
    unique (conversation_id, request_id),
    foreign key (conversation_id, request_id)
        references agent_submissions(conversation_id, request_id) on delete cascade
);
CREATE TABLE agent_queue_submission_origins (
    conversation_id text not null,
    request_id text not null,
    input_id text not null references agent_input_queue_identities(input_id) on delete cascade,
    primary key (conversation_id, request_id),
    foreign key (conversation_id, request_id)
        references agent_submissions(conversation_id, request_id) on delete cascade
);
CREATE TABLE agent_change_set_files (
    change_set_id text not null references agent_change_sets(id) on delete cascade,
    relative_path text not null check(length(relative_path) between 1 and 1024),
    before_sha256 text references content_objects(sha256) on delete restrict,
    after_sha256 text references content_objects(sha256) on delete restrict,
    before_executable integer check(before_executable in (0,1)),
    after_executable integer check(after_executable in (0,1)),
    source_json text check(source_json is null or json_valid(source_json)),
    primary key(change_set_id, relative_path),
    check(before_sha256 is not null or after_sha256 is not null),
    check((before_sha256 is null) = (before_executable is null)),
    check((after_sha256 is null) = (after_executable is null)),
    check((before_sha256 is null) = (source_json is null))
);
CREATE TABLE agent_object_staging (
    sha256 text primary key check(length(sha256) = 64 and sha256 not glob '*[^0-9a-f]*'),
    byte_size integer not null check(byte_size between 0 and 268435456),
    last_attempt_at text,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE agent_proposal_applications (
    id text primary key,
    change_set_id text not null references agent_change_sets(id) on delete restrict,
    direction text not null check(direction in ('apply','undo')),
    status text not null default 'prepared' check(status in
        ('prepared','applying','applied','recovery_required','rolled_back')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    unique(id, change_set_id)
);
CREATE TABLE agent_proposal_application_files (
    application_id text not null,
    change_set_id text not null,
    relative_path text not null,
    target_kind text not null check(target_kind in ('disk','editor')),
    expected_editor_session text,
    expected_editor_revision text,
    phase text not null default 'pending' check(phase in
        ('pending','dispatched','acknowledged','restored','conflict')),
    result_editor_revision text,
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    primary key(application_id, relative_path),
    foreign key(application_id, change_set_id)
        references agent_proposal_applications(id, change_set_id) on delete cascade,
    foreign key(change_set_id, relative_path)
        references agent_change_set_files(change_set_id, relative_path) on delete restrict,
    check((target_kind='disk' and expected_editor_session is null and
        expected_editor_revision is null and result_editor_revision is null) or
        (target_kind='editor' and length(expected_editor_session)=36 and
        length(expected_editor_revision)=36 and expected_editor_session is not null and
        expected_editor_revision is not null)),
    check(result_editor_revision is null or length(result_editor_revision)=36),
    check(target_kind!='editor' or phase!='acknowledged' or result_editor_revision is not null)
);
CREATE TABLE agent_editor_restorations (
    application_id text not null,
    relative_path text not null,
    restore_id text not null unique check(length(restore_id)=36),
    editor_session text not null check(length(editor_session)=36),
    expected_revision text not null check(length(expected_revision)=36),
    result_revision text check(result_revision is null or
        (length(result_revision)=36 and result_revision!=expected_revision)),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    primary key(application_id, relative_path),
    foreign key(application_id, relative_path)
        references agent_proposal_application_files(application_id, relative_path) on delete restrict
);
CREATE TABLE agent_proposal_undos (
    operation_id text primary key references agent_proposal_applications(id) on delete restrict,
    original_operation_id text not null references agent_proposal_applications(id) on delete restrict,
    schema_version integer not null default 1 check(schema_version=1),
    check(operation_id!=original_operation_id)
);
CREATE TABLE agent_proposal_undo_sources (
    operation_id text not null references agent_proposal_undos(operation_id) on delete restrict,
    relative_path text not null,
    source_json text check(source_json is null or
        (length(source_json)<=16384 and json_valid(source_json))),
    primary key(operation_id,relative_path),
    foreign key(operation_id,relative_path)
        references agent_proposal_application_files(application_id,relative_path) on delete restrict
);
CREATE TABLE agent_fork_turn_sources (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    turn_id text not null,
    source_conversation_id text not null references agent_conversations(id) on delete restrict,
    context_snapshot_id text not null,
    primary key (conversation_id, turn_id),
    check (conversation_id != source_conversation_id)
);
CREATE TABLE agent_conversation_deletions (
    request_id text primary key not null,
    conversation_id text not null unique,
    request_hash text not null check(length(request_hash)=64 and request_hash not glob '*[^0-9a-f]*'),
    deleted_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE agent_note_rejections (
    decision_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    page_id text not null,
    turn_id text not null,
    item_id text not null,
    proposal_id text not null check(length(proposal_id)=77 and substr(proposal_id,1,13)='note-rewrite:'),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    unique(conversation_id, item_id)
);
CREATE TABLE agent_note_applications (
    application_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    page_id text not null references note_pages(id) on delete cascade,
    turn_id text not null,
    item_id text not null,
    proposal_id text not null check(length(proposal_id)=77 and substr(proposal_id,1,13)='note-rewrite:'),
    before_revision integer not null check(before_revision>=0 and before_revision<9007199254740991),
    applied_revision integer not null check(applied_revision=before_revision+1),
    before_hash text not null check(length(before_hash)=64),
    after_hash text not null check(length(after_hash)=64),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    unique(conversation_id,item_id)
);
CREATE TABLE agent_note_undos (
    undo_id text primary key,
    application_id text not null unique references agent_note_applications(application_id) on delete cascade,
    before_revision integer not null check(before_revision>=1 and before_revision<9007199254740991),
    restored_revision integer not null check(restored_revision=before_revision+1),
    before_hash text not null check(length(before_hash)=64),
    restored_hash text not null check(length(restored_hash)=64),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE agent_submission_images (
 conversation_id text not null,
 request_id text not null,
 source_id text not null,
 content_sha256 text not null,
 media_type text not null,
 byte_size integer not null check(byte_size > 0 and byte_size <= 20971520),
 ordinal integer not null check(ordinal >= 0),
 primary key(conversation_id, request_id, source_id),
 unique(conversation_id, request_id, ordinal),
 foreign key(conversation_id, request_id) references agent_submissions(conversation_id, request_id) on delete cascade
);
CREATE TABLE agent_compactions (
    id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    turn_id text not null,
    history_sha256 text not null check(length(history_sha256)=64),
    original_message_count integer not null check(original_message_count >= 0),
    retained_message_count integer not null check(retained_message_count >= 1),
    omitted_message_count integer not null check(omitted_message_count >= 0),
    original_bytes integer not null check(original_bytes >= 0),
    retained_bytes integer not null check(retained_bytes >= 0),
    summary_input text not null,
    summary_text text,
    state text not null default 'projected' check(state in ('projected','summarized','failed')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE agent_mcp_approvals (
    server_id text primary key,
    environment_id text not null,
    revision text not null,
    approved_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE agent_subtasks (
    child_conversation_id text primary key,
    parent_conversation_id text not null,
    parent_context_snapshot_id text not null,
    child_context_snapshot_id text not null,
    depth integer not null check(depth >= 1 and depth <= 2),
    model_calls integer not null check(model_calls >= 0),
    tool_calls integer not null check(tool_calls >= 0),
    status text not null check(status in ('running','completed','canceled','failed','recovery_required')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    finished_at text
, approved_servers_json text not null default '[]');
CREATE TABLE agent_legacy_ai_run_bindings (
    ai_run_id text primary key references ai_runs(id) on delete cascade,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    request_id text not null,
    task_kind text not null,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')), terminal_status text, candidate_id text references ai_candidates(id) on delete set null,
    unique (conversation_id, request_id)
);
CREATE TABLE agent_paper_reading_legacy_turns (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    legacy_turn_id text not null,
    request_id text not null,
    turn_id text not null,
    ordinal integer not null check(ordinal >= 0),
    provider_id text not null,
    model_id text not null,
    reasoning_effort text,
    status text not null,
    input_hash text check(input_hash is null or length(input_hash) = 64),
    output_hash text check(output_hash is null or length(output_hash) = 64),
    input_tokens integer check(input_tokens is null or input_tokens >= 0),
    output_tokens integer check(output_tokens is null or output_tokens >= 0),
    context_window_tokens integer check(context_window_tokens is null or context_window_tokens > 0),
    context_window_source text,
    error_code text,
    error_message text,
    messages_json text not null check(json_valid(messages_json) and json_type(messages_json) = 'array'),
    raw_request_json text check(raw_request_json is null or json_valid(raw_request_json)),
    raw_response_json text check(raw_response_json is null or json_valid(raw_response_json)),
    created_at text not null,
    finished_at text,
    primary key(conversation_id, legacy_turn_id),
    unique(conversation_id, request_id),
    unique(conversation_id, turn_id)
);
CREATE TABLE agent_force_delete_markers (
    conversation_id text primary key,
    request_id text not null unique
);
CREATE TABLE writing_document_checkpoints (
    manuscript_id text not null references manuscripts(id) on delete cascade,
    relative_path text not null,
    revision integer not null check(revision between 1 and 9007199254740991),
    checkpoint_json text not null check(json_valid(checkpoint_json)),
    updated_at text not null,
    primary key (manuscript_id, relative_path)
);
CREATE TABLE agent_steering_resources (
    input_id text primary key references agent_steering_inputs(input_id) on delete cascade,
    input_json text not null,
    skill_instructions_json text not null
);
CREATE TABLE agent_turn_resource_grants (
    turn_id text primary key references agent_submissions(turn_id) on delete cascade,
    grants_json text not null
);
CREATE TABLE agent_host_shell_grants (
 conversation_id text primary key references agent_conversations(id) on delete cascade,
 host_kind text not null,
 resource_id text not null,
 revision text not null
);
CREATE TABLE agent_turn_shell_grants (
 turn_id text primary key references agent_submissions(turn_id) on delete cascade,
 grant_revision text not null
);
CREATE TABLE agent_host_execution_workspaces (
 turn_id text primary key references agent_submissions(turn_id) on delete cascade,
 manifest_json text not null,
 grant_revision text not null,
 created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE agent_active_context_windows (
    conversation_id text primary key not null references agent_conversations(id) on delete cascade,
    window_id text not null,
    foreign key(conversation_id, window_id) references agent_context_checkpoints(conversation_id, id)
);
CREATE TABLE agent_responses_window_bindings (
    turn_id text primary key references agent_submissions(turn_id) on delete cascade,
    window_id text not null references agent_context_checkpoints(id) on delete cascade
);
CREATE TABLE agent_rollback_authority (
    request_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    resource_kind text not null,
    resource_id text not null
);
CREATE TABLE agent_prefill_baselines (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    model_json text not null check (json_valid(model_json) and length(model_json) <= 4096),
    window_key text not null,
    rollback_epoch integer not null check (rollback_epoch >= 0),
    baseline_json text not null check (json_valid(baseline_json) and length(baseline_json) <= 2048),
    primary key (conversation_id, model_json, window_key, rollback_epoch)
);
CREATE TABLE agent_context_policies (
    turn_id text primary key references agent_submissions(turn_id) on delete cascade,
    policy_json text not null check (json_valid(policy_json) and length(policy_json) <= 131072)
);
CREATE TABLE agent_compaction_hook_audit (
    seq integer primary key autoincrement,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    operation_id text not null,
    turn_id text not null,
    stage text not null check(stage in ('pre_compact','post_compact','session_start_compact')),
    phase text not null check(phase in ('manual','pre_turn','mid_turn')),
    model_json text not null check(json_valid(model_json) and length(model_json) <= 16384),
    notification text not null check(notification in ('started','completed')),
    outcome text check(outcome in ('continue','stop','failed','canceled')),
    recorded_at_ms integer not null check(recorded_at_ms >= 0),
    unique(conversation_id,operation_id,turn_id,stage,notification),
    check((notification='started' and outcome is null) or
          (notification='completed' and outcome is not null))
);
CREATE TABLE agent_initial_context_windows (
    conversation_id text primary key not null references agent_conversations(id) on delete cascade,
    window_id text not null unique,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE agent_initial_window_metadata (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    window_id text not null references agent_initial_context_windows(window_id) on delete cascade,
    boundary_seq integer not null check (boundary_seq > 0),
    boundary_ordinal integer generated always as (boundary_seq - 1) stored,
    turn_id text not null,
    body text not null,
    primary key (conversation_id, window_id, boundary_seq),
    foreign key (conversation_id, boundary_ordinal) references "agent_journal_records"(conversation_id, ordinal) on delete cascade
);
CREATE TABLE agent_compact_hook_contexts (
    audit_seq integer primary key references agent_compaction_hook_audit(seq) on delete cascade,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    window_id text not null references agent_context_checkpoints(id) on delete cascade,
    turn_id text not null,
    boundary_seq integer not null check(boundary_seq > 0),
    boundary_ordinal integer generated always as (boundary_seq - 1) stored,
    contexts_json text not null check(json_valid(contexts_json) and json_type(contexts_json)='array'),
    foreign key(conversation_id,boundary_ordinal) references "agent_journal_records"(conversation_id,ordinal) on delete cascade
);
CREATE TABLE agent_inherited_hook_contexts (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    window_id text not null references agent_context_checkpoints(id) on delete cascade,
    source_audit_seq integer not null check(source_audit_seq > 0),
    source_conversation_id text not null,
    turn_id text not null,
    boundary_seq integer not null check(boundary_seq > 0),
    boundary_ordinal integer generated always as (boundary_seq - 1) stored,
    contexts_json text not null check(json_valid(contexts_json) and json_type(contexts_json)='array'),
    primary key(conversation_id,window_id,source_audit_seq),
    foreign key(conversation_id,boundary_ordinal) references "agent_journal_records"(conversation_id,ordinal) on delete cascade
);
CREATE TABLE "agent_responses_checkpoints" (
    turn_id text primary key not null references agent_submissions(turn_id) on delete cascade,
    schema_version integer not null check (schema_version in (1, 2, 3)),
    checkpoint_json text not null check (json_valid(checkpoint_json))
        check (length(cast(checkpoint_json as blob)) <= 33554432),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE agent_compaction_hook_handlers (
    audit_seq integer not null references agent_compaction_hook_audit(seq) on delete cascade,
    handler_id text not null check(length(handler_id)=36),
    display_order integer not null check(display_order between 0 and 31),
    outcome text check(outcome in ('continue','stop','failed','canceled')),
    primary key(audit_seq,handler_id),
    unique(audit_seq,display_order)
);
CREATE TABLE "agent_context_fragments" (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    window_id text not null,
    boundary_seq integer not null check (boundary_seq > 0),
    boundary_ordinal integer generated always as (boundary_seq - 1) stored,
    turn_id text not null,
    anchor_item_id text not null,
    fragments_json text not null check (json_valid(fragments_json) and json_type(fragments_json) = 'array'),
    primary key (conversation_id, window_id, boundary_seq),
    foreign key (conversation_id, boundary_ordinal) references "agent_journal_records"(conversation_id, ordinal) on delete cascade
);
CREATE TABLE reading_note_page_map (
    legacy_id text primary key,
    page_id text not null unique references note_pages(id) on delete cascade
);
CREATE TABLE "reading_note_sources" (
 block_id text primary key,
 page_id text not null unique references note_pages(id) on delete cascade,
 note_type text not null check(note_type in ('highlight','annotation','page_note')),
 color text not null,
 current_anchor_id text references source_anchors(id) on delete set null,
 paper_id_snapshot text not null, paper_title_snapshot text not null,
 attachment_id_snapshot text not null, attachment_name_snapshot text not null,
 content_sha256 text not null, page_index integer not null check(page_index>=0),
 page_label text, rects_json text not null check(json_valid(rects_json)),
 quote_exact text not null, quote_prefix text not null, quote_suffix text not null,
 locator_version integer not null, created_at text not null, updated_at text not null,
 selector_json text
);
CREATE TABLE "agent_context_checkpoints" (
    id text primary key not null,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    turn_id text not null,
    source_watermark integer not null check(source_watermark >= 0),
    previous_window_id text,
    schema_version integer not null check(schema_version in (1, 2, 3, 4)),
    checkpoint_json text not null check(json_valid(checkpoint_json)),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    unique(conversation_id, id)
);
CREATE TABLE agent_compaction_hook_trust (
    source_root text not null,
    handler_id text not null check(length(handler_id) = 36),
    host text not null check(host in ('writing', 'reading', 'review', 'notes')),
    provider_id text not null check(length(provider_id) between 1 and 256),
    model_id text not null check(length(model_id) between 1 and 256),
    model_revision text not null,
    source_device text not null,
    source_inode text not null,
    configuration_revision text not null
        check(length(configuration_revision) = 64
              and configuration_revision not glob '*[^0-9a-f]*'),
    revision integer not null check(revision between 1 and 9007199254740991),
    granted integer not null check(granted in (0, 1)),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    primary key (source_root, handler_id, host, provider_id, model_id, model_revision)
);
CREATE TABLE agent_hook_spill_artifacts (
 id text primary key not null check(length(id)=36),
 source_conversation_id text not null check(length(source_conversation_id)=36),
 source_window_id text not null check(length(source_window_id)=36),
 turn_id text not null check(length(turn_id)=36),
 phase text not null check(phase in ('manual','pre_turn','mid_turn')),
 model_json text not null check(json_valid(model_json) and json_type(model_json)='object'),
 content_sha256 text not null references content_objects(sha256),
 created_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE agent_hook_spill_previews (
 artifact_id text primary key not null references agent_hook_spill_artifacts(id) on delete cascade,
 preview_sha256 text not null check(length(preview_sha256)=64 and preview_sha256 not glob '*[^0-9a-f]*')
);
CREATE TABLE agent_hook_spill_grants (
 conversation_id text not null references agent_conversations(id) on delete cascade,
 window_id text not null references agent_context_checkpoints(id) on delete cascade,
 source_audit_seq integer not null check(source_audit_seq>0),
 artifact_id text not null references agent_hook_spill_previews(artifact_id),
 turn_id text not null,
 boundary_seq integer not null check(boundary_seq>0),
 boundary_ordinal integer generated always as (boundary_seq-1) stored,
 primary key(conversation_id,window_id,source_audit_seq,artifact_id),
 foreign key(conversation_id,boundary_ordinal) references "agent_journal_records"(conversation_id,ordinal) on delete cascade
);
CREATE TABLE agent_context_usage_observations (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    model_json text not null check(json_valid(model_json) and length(model_json) <= 4096),
    window_id text,
    window_key text not null check(window_key = coalesce(window_id, '')),
    rollback_epoch integer not null check(rollback_epoch >= 0),
    source_ordinal integer not null check(source_ordinal >= 0),
    sample_json text not null check(json_valid(sample_json) and length(sample_json) <= 8192),
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    primary key(conversation_id, model_json, window_key, rollback_epoch),
    foreign key(conversation_id, window_id)
        references agent_context_checkpoints(conversation_id, id) on delete cascade,
    foreign key(conversation_id, source_ordinal)
        references "agent_journal_records"(conversation_id, ordinal) on delete cascade
);
CREATE TABLE "ai_review_decisions" (
    id text primary key,
    candidate_id text not null references ai_candidates(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    action text not null check(action in (
        'accept_unchanged', 'accept_after_edit', 'reject', 'defer', 'request_more_evidence'
    )),
    rationale text not null default '',
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    target_object_kind text check(target_object_kind is null or target_object_kind in (
        'reading_unit', 'reference_record', 'derived_research_view', 'paper_portrait'
    )),
    target_object_id text,
    target_object_revision integer check(target_object_revision is null or target_object_revision >= 1),
    created_at text not null,
    check(
        (action in ('accept_unchanged', 'accept_after_edit')
         and target_object_kind is not null and target_object_id is not null
         and target_object_revision is not null)
        or (action not in ('accept_unchanged', 'accept_after_edit')
            and target_object_kind is null and target_object_id is null
            and target_object_revision is null)
    ),
    foreign key(candidate_id, candidate_revision)
        references ai_candidate_revisions(candidate_id, revision) on delete restrict
);
CREATE TABLE ai_overview_template_runs (
    run_id text primary key references ai_runs(id) on delete restrict,
    paper_id text not null references bibliographic_items(id) on delete restrict,
    portrait_candidate_id text not null,
    portrait_revision integer not null check(portrait_revision >= 1),
    template_json text not null check(json_valid(template_json)),
    created_at text not null,
    foreign key(portrait_candidate_id, portrait_revision) references ai_candidate_revisions(candidate_id, revision) on delete restrict
);
CREATE TABLE reading_unit_template_fields (
    reading_unit_id text primary key references structured_reading_units(id) on delete restrict,
    portrait_candidate_id text not null references ai_candidates(id) on delete restrict,
    field_id text not null check(length(field_id) between 1 and 64),
    created_at text not null
);
CREATE TABLE "ai_overview_field_confirmations" (
    id text primary key,
    batch_id text not null references ai_overview_confirmation_batches(id) on delete restrict,
    candidate_id text not null references ai_candidates(id) on delete restrict,
    candidate_revision integer not null check(candidate_revision >= 1),
    field_kind text not null check(length(field_kind) between 1 and 64),
    field_payload_hash text not null check(length(field_payload_hash) = 64),
    decision_kind text not null check(decision_kind in ('ai_unchanged', 'human_edited')),
    target_reading_unit_id text not null references structured_reading_units(id) on delete restrict,
    target_applied_revision integer not null check(target_applied_revision >= 1),
    previous_snapshot_json text check(previous_snapshot_json is null or json_valid(previous_snapshot_json)),
    created_at text not null,
    unique(batch_id, field_kind),
    foreign key(candidate_id, candidate_revision)
        references ai_candidate_revisions(candidate_id, revision) on delete restrict
);
CREATE TABLE ai_overview_field_review_resets (
    id text primary key,
    field_confirmation_id text not null unique references ai_overview_field_confirmations(id) on delete restrict,
    idempotency_key text not null unique check(length(idempotency_key) between 1 and 200),
    created_at text not null
);
CREATE TABLE word_explanations (
    id text primary key,
    attachment_id text not null references attachments(id) on delete cascade,
    content_sha256 text not null check(length(content_sha256) = 64),
    payload_json text not null check(json_valid(payload_json)),
    updated_at text not null
);
CREATE TABLE agent_evidence_images (
 id text primary key,
 content_sha256 text not null references content_objects(sha256) on delete cascade,
 media_type text not null check(media_type in ('image/png','image/jpeg','image/webp')),
 byte_size integer not null check(byte_size between 1 and 524288),
 draft_held integer not null check(draft_held in (0,1))
);
CREATE TABLE agent_text_reads (
 conversation_id text not null,
 path text not null,
 version text not null,
 snapshot_json text not null check(json_valid(snapshot_json)),
 primary key(conversation_id,path)
);
CREATE TABLE agent_text_patch_calls (
 conversation_id text not null,
 request_id text not null,
 input_sha256 text not null,
 state text not null check(state in ('running','complete')),
 results_json text not null check(json_valid(results_json)),
 primary key(conversation_id,request_id)
);
CREATE TABLE agent_note_patch_candidates (
 conversation_id text not null,
 page_id text not null,
 proposal_id text not null,
 generation integer not null check(generation>=1),
 baseline_json text not null check(json_valid(baseline_json)),
 candidate_json text not null check(json_valid(candidate_json)),
 state text not null check(state in ('pending','accepted','rejected','undone')), persistence_version integer
 not null default 1 check(persistence_version in (1,2)),
 primary key(conversation_id,page_id)
);
CREATE TABLE agent_note_patch_decisions (
 request_id text primary key,
 conversation_id text not null,
 proposal_id text not null,
 action text not null check(action in ('accept','reject','undo')),
 result_json text not null check(json_valid(result_json))
);
CREATE TABLE agent_note_patch_assets (
 conversation_id text not null,
 page_id text not null,
 content_sha256 text not null references content_objects(sha256),
 primary key(conversation_id,page_id,content_sha256),
 foreign key(conversation_id,page_id) references agent_note_patch_candidates(conversation_id,page_id) on delete cascade
);
CREATE TABLE agent_text_tool_contracts (
 conversation_id text not null,
 request_id text not null,
 version integer not null check(version in (1,2)),
 primary key(conversation_id,request_id),
 foreign key(conversation_id,request_id) references agent_submissions(conversation_id,request_id) on delete cascade
);
CREATE TABLE agent_text_read_scopes (
 conversation_id text not null,
 scope_request_id text not null,
 path text not null,
 version text not null,
 snapshot_json text not null check(json_valid(snapshot_json)),
 primary key(conversation_id,scope_request_id,path),
 foreign key(conversation_id,scope_request_id) references agent_submissions(conversation_id,request_id) on delete cascade
);
CREATE TABLE agent_note_decision_requests(
 request_id text primary key,
 conversation_id text not null references agent_conversations(id) on delete cascade,
 input_sha256 text not null,
 owner_boot text not null,
 owner_pid integer not null,
 state text not null check(state in('running','failed','complete')),
 error text
);
CREATE TABLE agent_note_review_receipts(
 request_id text primary key,
 conversation_id text not null references agent_conversations(id) on delete cascade,
 proposal_id text not null,
 input_sha256 text not null,
 result_json text not null check(json_valid(result_json)),
 before_json text not null check(json_valid(before_json)),
 after_json text not null check(json_valid(after_json)),
 formal_json text not null check(json_valid(formal_json))
);
CREATE TABLE agent_note_patch_snapshots(
 conversation_id text not null references agent_conversations(id) on delete cascade,
 proposal_id text not null,
 generation integer not null check(generation>=1),
 notes_json text not null check(json_valid(notes_json)),
 primary key(conversation_id,proposal_id,generation)
);
CREATE TABLE nal_state (
    id integer primary key check(id = 1),
    revision integer not null default 0,
    legacy_imported integer not null default 0 check(legacy_imported in (0,1))
, relation_semantics_version integer not null default 0
    check(relation_semantics_version in (0,1)));
CREATE TABLE nal_statements (
    id text primary key,
    subject text not null check(json_valid(subject)),
    predicate text not null check(json_valid(predicate)),
    origin text not null check(origin in ('human','legacy')),
    unique(subject,predicate)
);
CREATE TABLE nal_annotations (
    id text primary key,
    concept_id text references concepts(id) on delete cascade,
    statement_id text references nal_statements(id) on delete cascade,
    note_page_id text not null references note_pages(id) on delete cascade,
    check((concept_id is null) <> (statement_id is null))
);
CREATE TABLE nal_relation_rules (
    relation_concept_id text primary key references concepts(id) on delete cascade,
    kind text not null check(kind = 'transitive')
);
CREATE TABLE nal_concept_kinds (
    concept_id text primary key references concepts(id) on delete cascade,
    kind text not null check(kind in ('ordinary','relation'))
);
CREATE TABLE nal_query_collections (
    id integer primary key check (id = 1),
    revision integer not null default 0 check (revision >= 0),
    definitions text not null default '[]' check (json_valid(definitions)),
    cache text check (cache is null or json_valid(cache)),
    legacy_imported integer not null default 0 check (legacy_imported in (0, 1))
);
CREATE TABLE concepts (
    id text primary key,
    label text not null default '' check(length(label) <= 500),
    explanation text not null default '',
    disambiguation text not null default '' check(length(disambiguation) <= 1000),
    domain text not null default '' check(length(domain) <= 500),
    tradition text not null default '' check(length(tradition) <= 500),
    period text not null default '' check(length(period) <= 200),
    provenance_kind text not null default 'human_original'
        check(provenance_kind in ('human_original', 'ai_accepted_unchanged', 'ai_accepted_after_edit')),
    revision integer not null default 1 check(revision >= 1),
    created_at text not null,
    updated_at text not null,
    deleted_at text
);
CREATE TABLE manuscript_bibliography_files (
    manuscript_id text not null references manuscripts(id) on delete cascade,
    relative_path text not null,
    original_content text not null,
    support_content text not null,
    content_hash text not null,
    primary key (manuscript_id, relative_path)
);
CREATE TABLE manuscript_bibliography_members (
    manuscript_id text not null,
    relative_path text not null,
    entry_id text not null references manuscript_bibliography_entries(id) on delete cascade,
    primary key (manuscript_id, relative_path, entry_id),
    foreign key (manuscript_id, relative_path)
        references manuscript_bibliography_files(manuscript_id, relative_path) on delete cascade
);
CREATE TABLE browser_capture_sessions (
    scope text not null,
    session_id text not null,
    operation text not null check(operation in ('items', 'webpage', 'standalone')),
    request_sha256 text not null check(length(request_sha256) = 64),
    payload_json text not null check(json_valid(payload_json)),
    receipt_json text not null check(json_valid(receipt_json)),
    created_at text not null,
    primary key (scope, session_id)
);
CREATE TABLE manuscript_citation_key_bases (
    manuscript_id text not null references manuscripts(id) on delete cascade,
    reference_id text not null,
    base_key text not null,
    primary key (manuscript_id, reference_id)
);
CREATE TABLE manuscript_citation_key_writes (
    manuscript_id text primary key references manuscripts(id) on delete cascade,
    payload_json text not null
);
CREATE TABLE structured_resources (
    id text primary key,
    kind text not null check(kind in ('portrait','structuredReading','readingTemplate')),
    paper_id text references bibliographic_items(id) on delete cascade,
    title text not null,
    revision integer not null default 0 check(revision >= 0),
    content_json text check(content_json is null or json_valid(content_json)),
    baseline_json text check(baseline_json is null or json_valid(baseline_json)),
    reviewed_fields_json text not null default '[]' check(json_valid(reviewed_fields_json)),
    protected_fields_json text not null default '[]' check(json_valid(protected_fields_json)),
    template_id text references structured_resources(id),
    template_revision integer,
    created_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    unique(paper_id,kind),
    check((kind = 'readingTemplate' and paper_id is null) or (kind != 'readingTemplate' and paper_id is not null))
);
CREATE TABLE structured_resource_revisions (
    resource_id text not null references structured_resources(id) on delete cascade,
    revision integer not null check(revision >= 1),
    content_json text check(content_json is null or json_valid(content_json)),
    baseline_json text check(baseline_json is null or json_valid(baseline_json)),
    reviewed_fields_json text not null check(json_valid(reviewed_fields_json)),
    protected_fields_json text not null check(json_valid(protected_fields_json)),
    editor_kind text not null check(editor_kind in ('human','agent','migration','review')),
    source_snapshot_id text,
    template_id text,
    template_revision integer,
    created_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    primary key(resource_id,revision)
);
CREATE TABLE structured_resource_drafts (
    id text primary key,
    resource_id text not null references structured_resources(id) on delete cascade,
    creator_scope text not null,
    creator_conversation_id text,
    base_revision integer not null check(base_revision >= 0),
    revision integer not null check(revision >= 1),
    content text not null,
    content_hash text not null check(length(content_hash) = 64),
    source_snapshot_id text,
    errors_json text not null default '[]' check(json_valid(errors_json)),
    updated_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    unique(resource_id,creator_scope)
);
CREATE TABLE structured_resource_receipts (
    request_id text primary key,
    resource_id text not null references structured_resources(id) on delete cascade,
    revision integer not null check(revision >= 0),
    content_hash text not null,
    operation text not null,
    request_hash text not null,
    conversation_id text,
    submission_id text,
    created_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    foreign key(resource_id,revision) references structured_resource_revisions(resource_id,revision)
);
CREATE TABLE structured_resource_operations (
    request_id text primary key,
    resource_id text not null references structured_resources(id) on delete cascade,
    request_hash text not null,
    result_json text not null check(json_valid(result_json)),
    conversation_id text,
    submission_id text,
    created_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE structured_resource_creations (
    request_id text primary key,
    resource_id text not null references structured_resources(id) on delete cascade,
    creator_conversation_id text
);
CREATE TABLE structured_resource_legacy_imports (
    import_key text primary key,
    imported_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE structured_resource_legacy_versions (
    legacy_id text not null,
    legacy_revision integer not null,
    resource_id text not null references structured_resources(id) on delete cascade,
    payload_json text not null check(json_valid(payload_json)),
    primary key(legacy_id,legacy_revision)
);
CREATE TABLE agent_context_configurations (
    conversation_id text primary key references agent_conversations(id) on delete cascade,
    revision integer not null check(revision >= 1),
    state_json text not null check(json_valid(state_json)),
    updated_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ai_resource_template_runs (
    run_id text primary key references ai_runs(id) on delete cascade,
    paper_id text not null references bibliographic_items(id) on delete cascade,
    template_id text not null references structured_resources(id),
    template_revision integer not null,
    selection_revision integer not null,
    template_json text not null check(json_valid(template_json)),
    foreign key(template_id,template_revision)
        references structured_resource_revisions(resource_id,revision)
);
CREATE TABLE structured_resource_field_sources (
    resource_id text not null,
    revision integer not null,
    field_id text not null,
    source_snapshot_id text not null,
    primary key(resource_id,revision,field_id,source_snapshot_id),
    foreign key(resource_id,revision) references structured_resource_revisions(resource_id,revision) on delete cascade
);
CREATE TABLE structured_paper_template_owners (
    template_id text primary key references structured_resources(id) on delete cascade,
    paper_id text not null unique references bibliographic_items(id) on delete cascade
);
CREATE TABLE structured_template_draft_adoptions (
    draft_id text primary key references structured_resource_drafts(id) on delete cascade,
    reading_resource_id text not null references structured_resources(id) on delete cascade,
    expected_reading_revision integer not null check(expected_reading_revision>=0)
);
CREATE TABLE structured_resource_write_intents (
    request_id text primary key,
    resource_id text not null references structured_resources(id) on delete cascade,
    request_hash text not null,
    draft_id text not null,
    draft_revision integer not null check(draft_revision>=1),
    creator_scope text not null,
    created_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE paper_generation_conversations (
    paper_id text primary key references bibliographic_items(id) on delete cascade,
    conversation_id text references agent_conversations(id) on delete set null
);
CREATE TABLE hbs_note_baselines (
    page_id text primary key references note_pages(id) on delete cascade,
    baseline_json text not null check(json_valid(baseline_json))
);
CREATE TABLE hbs_commit_receipts (
    kind text not null,
    resource_id text not null,
    request_id text not null,
    fingerprint text not null,
    result_json text not null check(json_valid(result_json)),
    primary key(kind, resource_id, request_id)
);
CREATE TABLE hbs_text_documents (
    id text primary key,
    revision integer not null default 0 check(revision >= 0),
    content text not null,
    baseline text not null
);
CREATE TABLE hbs_note_baseline_assets (
 page_id text not null references hbs_note_baselines(page_id) on delete cascade,
 content_sha256 text not null references content_objects(sha256) on delete restrict,
 primary key(page_id,content_sha256)
);
CREATE TABLE note_favorite_order (
    page_id text primary key references note_pages(id) on delete cascade,
    position integer not null check(position >= 0)
);
CREATE TABLE hbs_preservations (
 kind text not null check(kind in ('note','structured','text')),
 resource_id text not null,
 checkpoint_json text not null check(json_valid(checkpoint_json) and json_extract(checkpoint_json,'$.format')=1 and json_extract(checkpoint_json,'$.kind')=kind),
 revision integer not null default 1 check(revision>0),
 updated_at text not null default(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 primary key(kind,resource_id)
);
CREATE TABLE hbs_preservation_assets (
 kind text not null,
 resource_id text not null,
 content_sha256 text not null references content_objects(sha256) on delete restrict,
 primary key(kind,resource_id,content_sha256),
 foreign key(kind,resource_id) references hbs_preservations(kind,resource_id) on delete cascade
);
CREATE TABLE "note_conflict_resolutions" (
 request_id text primary key,
 page_id text references note_pages(id) on delete cascade,
 request_json text not null check(json_valid(request_json)),
 result_json text not null check(json_valid(result_json))
);
CREATE TABLE note_metadata_batch_receipts (
    operation_id text primary key,
    request_json text not null,
    receipt_json text not null,
    created_at text not null
);
CREATE TABLE note_page_catalog (
    id text primary key references note_pages(id) on delete cascade,
    title text not null,
    category text not null check(category in ('independent','dependent')),
    source_id text, source_label text not null,
    updated_at text not null, status text not null,
    is_favorite integer not null, favorite_position integer not null,
    revision integer not null
, catalog_title_key blob not null default X'', catalog_title_down blob not null default X'', catalog_category_key blob not null default X'', catalog_category_down blob not null default X'', catalog_source_key blob not null default X'', catalog_source_down blob not null default X'', catalog_updated_ms integer);
CREATE TABLE note_page_catalog_state(id integer primary key check(id=1), generation integer not null);
CREATE TABLE note_catalog_projection_errors (
 block_id text primary key references note_blocks(id) on delete cascade,
 page_id text not null references note_pages(id) on delete cascade,
 error_code text not null,cause text not null
);
CREATE TABLE note_catalog_blocks (
 block_id text primary key references note_blocks(id) on delete cascade,
 page_id text not null references note_pages(id) on delete cascade,
 parent_id text,position integer not null,search_text text not null,first_line text not null,folded_text text not null
);
CREATE TABLE note_catalog_title_cache (
 page_id text primary key references note_pages(id) on delete cascade,body_title text not null
);
CREATE TABLE note_catalog_title_dirty (
 page_id text primary key references note_pages(id) on delete cascade
);
CREATE TABLE note_catalog_search_state (id integer primary key check(id=1),generation integer not null);
CREATE VIRTUAL TABLE note_catalog_block_search using fts5(folded_text,
 content='note_catalog_blocks',content_rowid='rowid',tokenize='trigram');
CREATE TABLE note_catalog_metadata_text (
 page_id text primary key references note_page_catalog(id) on delete cascade,search_text text not null,folded_text text not null
);
CREATE VIRTUAL TABLE note_catalog_metadata_search using fts5(folded_text,
 content='note_catalog_metadata_text',content_rowid='rowid',tokenize='trigram');
CREATE TABLE note_catalog_order_state (
    id integer primary key check(id=1),
    collation_version text not null,
    time_version text not null
);
CREATE TABLE writing_note_catalog (
 manuscript_id text not null,relative_path text not null,
 note_id text,
 id text generated always as (case when note_id is not null then 'writing:' || json_array(manuscript_id,note_id) end) stored,
 source_hash text not null,title text not null,source_label text not null,
 status text not null check(status in ('active','archived')),
 updated_at text not null,updated_ms integer,
 state text not null default 'pending' check(state in ('pending','ready','error')),
 error_cause text,
 title_key blob not null,title_down blob not null,
 source_key blob not null,source_down blob not null,
 metadata_text text not null,
 primary key(manuscript_id,relative_path),unique(manuscript_id,note_id),
 foreign key(manuscript_id,relative_path) references manuscript_files(manuscript_id,relative_path) on update cascade on delete cascade
);
CREATE TABLE writing_note_catalog_state (id integer primary key check(id=1),generation integer not null, projection_version text not null default 'writing-note-text/v1');
CREATE TABLE writing_note_catalog_body (
 manuscript_id text not null,relative_path text not null,search_text text not null,folded_text text not null,
 primary key(manuscript_id,relative_path),
 foreign key(manuscript_id,relative_path) references writing_note_catalog(manuscript_id,relative_path) on update cascade on delete cascade
);
CREATE VIRTUAL TABLE writing_note_catalog_metadata_search using fts5(metadata_text,content='writing_note_catalog',content_rowid='rowid',tokenize='trigram');
CREATE VIRTUAL TABLE writing_note_catalog_body_search using fts5(folded_text,content='writing_note_catalog_body',content_rowid='rowid',tokenize='trigram');
CREATE TABLE writing_note_catalog_counts (
 status text not null check(status in ('active','archived')),
 state text not null check(state in ('pending','ready','error')),
 count integer not null check(count>=0),primary key(status,state)
);
CREATE TABLE note_catalog_metadata_pending (
 page_id text primary key references note_page_catalog(id) on delete cascade
);
CREATE TABLE data_runtime_state (
    singleton integer primary key check(singleton = 1),
    schema_version integer not null check(schema_version = 1),
    epoch text not null,
    materialized_position integer not null check(materialized_position >= 0),
    bootstrap_state text not null check(bootstrap_state in ('preparing', 'ready'))
);
CREATE TABLE data_operation_receipts (
    operation_id text primary key,
    epoch text not null,
    position integer not null unique check(position > 0),
    fingerprint blob not null check(length(fingerprint) = 32),
    result_json text not null check(json_valid(result_json))
);
CREATE TABLE data_projection_control (
    singleton integer primary key check(singleton = 1),
    coalesce_text integer not null check(coalesce_text in (0, 1))
);
CREATE TABLE "agent_messages" (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    item_id text not null,
    turn_id text not null,
    role text not null check(role in ('userMessage', 'assistantMessage', 'reasoningSummary')),
    start_ordinal integer not null check(start_ordinal >= 0),
    last_ordinal integer not null check(last_ordinal >= start_ordinal),
    completed integer not null default 0 check(completed in (0, 1)),
    body text not null default '',
    primary key(conversation_id, item_id)
);
CREATE TABLE agent_reasoning_parts (
    conversation_id text not null,
    item_id text not null,
    part_ordinal integer not null check(part_ordinal >= 0),
    summary_index text not null,
    start_byte integer not null check(start_byte >= 0),
    len_byte integer not null check(len_byte >= 0),
    primary key(conversation_id,item_id,part_ordinal),
    foreign key(conversation_id,item_id)
        references agent_messages(conversation_id,item_id) on delete cascade
);
CREATE TABLE data_sql_operation_receipts (
    operation_id text primary key not null,
    epoch text not null,
    kind text not null check(length(kind) > 0),
    version integer not null check(version > 0),
    fingerprint blob not null check(typeof(fingerprint) = 'blob' and length(fingerprint) = 32),
    sql_fence_position integer not null check(sql_fence_position >= 0),
    result_json text not null check(json_valid(result_json))
);
CREATE TABLE data_journal_operation_ids (
    conversation_id text not null,
    batch_id text not null,
    operation_id text not null unique,
    primary key(conversation_id, batch_id),
    check(operation_id = data_journal_operation_id(conversation_id, batch_id))
);
CREATE TABLE agent_rolled_back_turns (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    turn_id text not null,
    rollback_ordinal integer not null check(rollback_ordinal >= 0),
    primary key(conversation_id, turn_id)
);
CREATE TABLE agent_compaction_preparations (
    conversation_id text not null,
    request_id text not null,
    expected_revision integer not null check(expected_revision >= 0 and expected_revision <= 9007199254740991),
    primary key(conversation_id, request_id),
    foreign key(conversation_id, request_id)
        references agent_submissions(conversation_id, request_id) on delete cascade
);
CREATE TABLE agent_legacy_import_recovery_guards (
    conversation_id text primary key not null references agent_conversations(id) on delete cascade
);
CREATE TABLE agent_legacy_event_intents (
    conversation_id text primary key not null references agent_conversations(id) on delete cascade,
    paper_id text not null,
    legacy_session_id text not null,
    epoch text not null,
    session_json text not null check(json_valid(session_json) and json_type(session_json) = 'object'),
    turns_json text not null check(json_valid(turns_json) and json_type(turns_json) = 'array'),
    source_sha256 text not null check(length(source_sha256) = 64),
    event_count integer not null check(event_count >= 0),
    payloads_json text not null check(json_valid(payloads_json) and json_type(payloads_json) = 'array'),
    payloads_sha256 text not null check(length(payloads_sha256) = 64)
);
CREATE TABLE agent_child_cleanup_intents (
    child_id text primary key not null,
    request_id text not null,
    prepare_operation_id text not null unique,
    archive_operation_id text not null unique,
    expected_watermark integer not null check(expected_watermark >= 0 and expected_watermark <= 9007199254740991),
    epoch text not null,
    version integer not null check(version = 1)
);
CREATE TABLE agent_steering_handoffs (
    steering_input_id text primary key not null,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    queue_input_id text not null,
    operation_id text not null unique,
    epoch text not null,
    intent_json text not null check(json_valid(intent_json)),
    unique(conversation_id, queue_input_id)
);
CREATE TABLE agent_compact_session_start (
    ordinal integer primary key autoincrement,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    window_id text not null,
    unique(conversation_id, window_id),
    foreign key(conversation_id, window_id)
        references agent_context_checkpoints(conversation_id, id) on delete cascade
);
CREATE TABLE agent_stop_hook_admissions (
    invocation_id text primary key check(length(invocation_id)=36),
    conversation_id text not null references agent_conversations(id) on delete cascade,
    turn_id text not null check(length(turn_id)=36),
    event_name text not null check(event_name in ('stop','subagent_stop')),
    model_json text not null check(json_valid(model_json) and length(model_json)<=16384),
    boundary_seq integer not null check(boundary_seq>=0),
    admitted_at_ms integer not null check(admitted_at_ms>=0)
);
CREATE TABLE agent_stop_hook_handlers (
    invocation_id text not null references agent_stop_hook_admissions(invocation_id) on delete cascade,
    ordinal integer not null check(ordinal between 0 and 31),
    handler_id text not null check(length(handler_id)=36),
    run_id text not null unique check(length(run_id)=36),
    primary key(invocation_id,ordinal),
    unique(invocation_id,handler_id),
    unique(invocation_id,ordinal,run_id)
);
CREATE TABLE agent_stop_hook_results (
    invocation_id text not null,
    ordinal integer not null,
    run_id text not null,
    outcome_json text not null check(json_valid(outcome_json)),
    primary key(invocation_id,ordinal),
    foreign key(invocation_id,ordinal,run_id)
        references agent_stop_hook_handlers(invocation_id,ordinal,run_id) on delete cascade
);
CREATE TABLE agent_stop_hook_finishes (
    invocation_id text primary key references agent_stop_hook_admissions(invocation_id) on delete cascade,
    canceled integer not null check(canceled in (0,1)),
    finished_at_ms integer not null check(finished_at_ms>=0)
);
CREATE TABLE literature_cleanup_rows (
    item_id text not null,
    table_name text not null,
    row_key integer not null,
    primary key(item_id, table_name, row_key)
) without rowid;
CREATE TABLE "ai_provider_settings" (
    provider_id text primary key check(provider_id in (
        'fixture-generation', 'deepseek', 'qwen-embedding', 'openai', 'openai_api', 'qwen'
    )),
    provider_kind text not null check(provider_kind in ('generation', 'embedding')),
    enabled integer not null default 0 check(enabled in (0, 1)),
    base_url text not null default '',
    region text not null default '',
    model_id text not null default '',
    thinking_mode text not null default 'disabled'
        check(thinking_mode in ('disabled', 'enabled')),
    timeout_ms integer not null default 60000 check(timeout_ms between 1000 and 300000),
    updated_at text not null
);
CREATE TABLE data_runtime_environments (
    singleton integer primary key check(singleton = 1),
    format_version integer not null check(format_version = 1),
    minimum_writer_generation integer not null check(minimum_writer_generation >= 1),
    migration_id text not null check(length(migration_id) = 36),
    epoch text not null check(length(epoch) = 36),
    source_schema_version integer not null check(source_schema_version >= 0),
    accepted_position integer not null check(accepted_position >= 0),
    snapshot_sha256 text not null check(length(snapshot_sha256) = 64),
    generation_directory text not null,
    state text not null check(state in ('retired', 'active'))
);
CREATE TABLE knowledge_map_state (
    singleton integer primary key check (singleton = 1),
    legacy_imported integer not null check (legacy_imported in (0, 1)),
    themes_revision integer not null check (themes_revision >= 0)
);
CREATE TABLE knowledge_maps (
    id text primary key check (length(id) between 1 and 128),
    title text not null check (length(title) between 1 and 1024),
    description text not null,
    accent text not null,
    layout text check (layout in ('tree', 'graph')),
    settings_json text check (settings_json is null or json_valid(settings_json)),
    thumbnail_layout text check (thumbnail_layout in ('tree', 'graph')),
    thumbnail_x real,
    thumbnail_y real,
    thumbnail_width real check (thumbnail_width is null or thumbnail_width > 0),
    favorite integer check (favorite in (0, 1)),
    theme_json text check (theme_json is null or json_valid(theme_json)),
    revision integer not null check (revision >= 1),
    created_at text not null,
    updated_at text not null,
    check ((thumbnail_layout is null) = (thumbnail_x is null)
       and (thumbnail_layout is null) = (thumbnail_y is null)
       and (thumbnail_layout is null) = (thumbnail_width is null))
);
CREATE TABLE knowledge_map_nodes (
    map_id text not null references knowledge_maps(id) on delete cascade,
    id text not null check (length(id) between 1 and 128),
    ordinal integer not null check (ordinal >= 0),
    parent_id text,
    label text not null,
    x real not null,
    y real not null,
    expanded integer check (expanded in (0, 1)),
    graph_x real,
    graph_y real,
    pinned integer check (pinned in (0, 1)),
    style_json text check (style_json is null or json_valid(style_json)),
    branch_json text check (branch_json is null or json_valid(branch_json)),
    primary key (map_id, id),
    unique (map_id, ordinal),
    check ((graph_x is null) = (graph_y is null))
);
CREATE TABLE knowledge_map_associations (
    map_id text not null references knowledge_maps(id) on delete cascade,
    id text not null check (length(id) between 1 and 128),
    ordinal integer not null check (ordinal >= 0),
    from_node text not null,
    to_node text not null,
    primary key (map_id, id),
    unique (map_id, ordinal)
);
CREATE TABLE knowledge_map_references (
    map_id text not null references knowledge_maps(id) on delete cascade,
    id text not null check (length(id) between 1 and 128),
    ordinal integer not null check (ordinal >= 0),
    kind text not null check (kind in ('note', 'map', 'external')),
    target_id text not null,
    label text not null,
    created_at text not null,
    primary key (map_id, id),
    unique (map_id, ordinal)
);
CREATE TABLE knowledge_map_themes (
    id text primary key check (length(id) between 1 and 128),
    ordinal integer not null unique check (ordinal >= 0),
    name text not null check (length(name) between 1 and 256),
    style_json text not null check (json_valid(style_json))
);
CREATE TABLE knowledge_map_commit_receipts (
    request_id text primary key check (length(request_id) between 1 and 128),
    fingerprint text not null check (length(fingerprint) = 64),
    result_json text not null check (json_valid(result_json)),
    sequence integer not null unique
);
CREATE TABLE plugin_data_migrations (
    plugin_id text not null check (length(plugin_id) between 1 and 128),
    version integer not null check (version >= 1),
    sha256 text not null check (length(sha256) = 64),
    applied_at text not null,
    primary key (plugin_id, version)
) without rowid;
CREATE TABLE plugin_operation_receipts (
    plugin_id text not null check (length(plugin_id) between 1 and 128),
    request_id text not null check (length(request_id) between 1 and 128),
    operation text not null,
    payload_sha256 text not null check (length(payload_sha256) = 64),
    result_json text not null check (json_valid(result_json)),
    created_at text not null,
    primary key (plugin_id, request_id)
) without rowid;
CREATE TABLE plugin_data_adoptions (
    table_name text primary key check (length(table_name) between 1 and 128),
    plugin_id text not null check (length(plugin_id) between 1 and 128),
    adopted_at text not null
) without rowid;
CREATE TABLE plugin_data_crossings (
    plugin_id text not null,
    kind text not null check (kind in ('trigger', 'view')),
    object_name text not null,
    table_name text not null,
    recorded_at text not null,
    primary key (plugin_id, object_name, table_name)
) without rowid;
CREATE TABLE agent_paper_analysis_bindings (
    workflow_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    paper_id text not null,
    context_snapshot_id text not null,
    created_at text not null
);
CREATE TABLE agent_paper_analysis_submissions (
    attempt_id text primary key,
    conversation_id text not null references agent_conversations(id) on delete cascade,
    request_id text not null,
    turn_id text not null,
    context_snapshot_id text not null,
    paper_id text not null,
    created_at text not null,
    ai_run_id text references ai_runs(id) on delete set null,
    candidate_id text references ai_candidates(id) on delete set null,
    terminal_status text,
    updated_at text,
    unique(conversation_id, request_id),
    unique(conversation_id, turn_id)
);
CREATE TABLE agent_paper_reading_history_migrations (
    paper_id text not null,
    legacy_session_id text not null,
    conversation_id text not null unique references agent_conversations(id) on delete cascade,
    expected_event_count integer not null check(expected_event_count >= 0),
    status text not null check(status in ('pending', 'complete')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    completed_at text,
    event_intent_required integer not null default 0 check(event_intent_required in (0, 1)),
    primary key(paper_id, legacy_session_id)
);
CREATE TABLE agent_paper_reading_legacy_sessions (
    conversation_id text primary key references agent_conversations(id) on delete cascade,
    paper_id text not null,
    legacy_session_id text not null,
    attachment_ids_json text not null check(json_valid(attachment_ids_json) and json_type(attachment_ids_json) = 'array'),
    parse_run_ids_json text not null check(json_valid(parse_run_ids_json) and json_type(parse_run_ids_json) = 'array'),
    bootstrap_kind text not null check(bootstrap_kind in ('fresh_paper', 'structured_history')),
    source_workflow_id text,
    source_workflow_revision integer check(source_workflow_revision is null or source_workflow_revision >= 1),
    bootstrap_messages_json text not null check(json_valid(bootstrap_messages_json) and json_type(bootstrap_messages_json) = 'array'),
    bootstrap_hash text check(bootstrap_hash is null or length(bootstrap_hash) = 64),
    status text not null,
    title text not null,
    created_at text not null,
    updated_at text not null,
    unique(paper_id, legacy_session_id)
);
CREATE TABLE agent_paper_submission_scopes (
    conversation_id text not null,
    request_id text not null,
    turn_id text not null unique,
    paper_id text not null,
    paper_context_snapshot_id text not null,
    context_hash text not null check(length(context_hash) = 64),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    primary key(conversation_id, request_id),
    foreign key(conversation_id, request_id)
        references agent_submissions(conversation_id, request_id) on delete cascade
);
CREATE TABLE "ai_evidence_items" (
    id text primary key,
    bundle_id text not null references "ai_evidence_bundles"(id) on delete restrict,
    citation_key text not null check(length(citation_key) between 1 and 80),
    ordinal integer not null check(ordinal >= 0),
    anchor_id text not null,
    paper_id text not null,
    paper_title text not null,
    attachment_id text not null,
    content_sha256 text not null check(length(content_sha256) = 64),
    page_index integer not null check(page_index >= 0),
    page_label text,
    quote_exact text not null check(length(trim(quote_exact)) > 0),
    quote_prefix text not null default '',
    quote_suffix text not null default '',
    context_text text not null,
    relation_kind text not null check(relation_kind in ('direct_quote', 'context')),
    validation_status text not null check(validation_status in ('valid', 'invalid')),
    created_at text not null,
    unique(bundle_id, citation_key),
    unique(bundle_id, ordinal)
);
CREATE TABLE ai_candidate_recovery_audits (
    id text primary key,
    candidate_id text not null unique references ai_candidates(id) on delete restrict,
    run_id text not null references ai_runs(id) on delete restrict,
    workflow_id text,
    recovery_kind text not null check(recovery_kind in (
        'run_only', 'paper_overview', 'paper_concept_map'
    )),
    recovery_reason text not null,
    recovery_version integer not null check(recovery_version >= 1),
    original_run_status text not null,
    original_run_error_code text,
    original_run_error_message text,
    original_attempt_status text,
    original_attempt_error_code text,
    original_attempt_error_message text,
    recovered_at text not null
);
CREATE TABLE browser_capture_items (
    scope text not null,
    session_id text not null,
    external_id text not null,
    item_id text,
    original_item_type text not null,
    raw_json text not null check(json_valid(raw_json)),
    primary key (scope, session_id, external_id),
    foreign key (scope, session_id)
        references browser_capture_sessions(scope, session_id) on delete cascade
);
CREATE TABLE browser_capture_attachments (
    scope text not null,
    session_id text not null,
    external_id text not null,
    item_id text,
    attachment_id text,
    request_sha256 text not null check(length(request_sha256) = 64),
    metadata_json text not null check(json_valid(metadata_json)),
    content_sha256 text not null check(length(content_sha256) = 64),
    receipt_json text not null check(json_valid(receipt_json)),
    created_at text not null,
    primary key (scope, session_id, external_id),
    foreign key (scope, session_id)
        references browser_capture_sessions(scope, session_id) on delete cascade
);
CREATE TABLE docling_parse_runs (
    id text primary key,
    item_id text not null,
    attachment_id text not null,
    content_sha256 text not null references content_objects(sha256) on delete restrict,
    service_base_url text not null,
    docling_status text not null,
    parse_status text not null check(parse_status in ('running', 'success', 'partial_success', 'failure')),
    json_content text check(json_content is null or json_valid(json_content)),
    raw_response text not null check(json_valid(raw_response)),
    error_message text,
    processing_time_seconds real,
    created_at text not null,
    finished_at text not null
);
CREATE TABLE "citation_bindings" (
    manuscript_id text not null references manuscripts(id) on delete cascade,
    literature_item_id text,
    source_item_id text not null,
    citation_key text not null check(length(citation_key) between 1 and 128),
    bibtex_entry text not null,
    state text not null default 'active' check(state in ('active', 'missing_source')),
    pinned_at text not null,
    updated_at text not null,
    primary key (manuscript_id, source_item_id),
    unique (manuscript_id, citation_key)
);
CREATE TABLE "manuscript_bibliography_entries" (
    id text primary key,
    manuscript_id text not null references manuscripts(id) on delete cascade,
    citation_key text not null,
    original_key text not null,
    original_bibtex text not null,
    imported_draft_json text not null,
    bibtex_entry text not null,
    literature_item_id text,
    library_snapshot_json text,
    unique (manuscript_id, citation_key)
);
CREATE TABLE "agent_conversation_bindings" (
    conversation_id text not null references agent_conversations(id) on delete cascade,
    resource_kind text not null check (
        length(resource_kind) between 1 and 64
        and resource_kind glob '[A-Za-z]*'
        and resource_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    resource_id text not null check (length(resource_id) between 1 and 256),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    primary key (conversation_id, resource_kind, resource_id)
);
CREATE TABLE "agent_conversation_forks" (
    child_id text primary key not null references agent_conversations(id) on delete cascade,
    parent_id text not null references agent_conversations(id) on delete restrict,
    through_turn_id text not null,
    parent_end_seq integer not null check (parent_end_seq > 0),
    resource_kind text not null check (
        length(resource_kind) between 1 and 64
        and resource_kind glob '[A-Za-z]*'
        and resource_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    resource_id text not null,
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    check (child_id != parent_id)
);
CREATE TABLE "ai_runs" (
    id text primary key,
    task_kind text not null check (
        length(task_kind) between 1 and 64
        and task_kind glob '[A-Za-z]*'
        and task_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    status text not null check (
        length(status) between 1 and 64
        and status glob '[A-Za-z]*'
        and status not glob '*[^A-Za-z0-9_.:-]*'
    ),
    provider_id text not null references ai_provider_settings(provider_id) on delete restrict,
    model_id text not null,
    pipeline_version text not null,
    prompt_version text not null,
    output_schema_version integer not null check(output_schema_version >= 1),
    user_goal text not null default '' check(length(cast(user_goal as blob)) <= 64000),
    scope_hash text not null check(length(scope_hash) = 64),
    input_item_count integer not null default 0 check(input_item_count >= 0),
    max_input_tokens integer not null check(max_input_tokens between 1 and 1000000),
    max_output_tokens integer not null check(max_output_tokens between 1 and 100000),
    timeout_ms integer not null check(timeout_ms between 1000 and 300000),
    cloud_consent_version text,
    cloud_consented_at text,
    cancel_requested integer not null default 0 check(cancel_requested in (0, 1)),
    input_tokens integer check(input_tokens is null or input_tokens >= 0),
    output_tokens integer check(output_tokens is null or output_tokens >= 0),
    cache_hit_tokens integer check(cache_hit_tokens is null or cache_hit_tokens >= 0),
    cache_miss_tokens integer check(cache_miss_tokens is null or cache_miss_tokens >= 0),
    error_code text,
    error_message text,
    created_at text not null,
    started_at text,
    finished_at text,
    updated_at text not null,
    reasoning_effort text,
    context_snapshot_id text,
    check(
        (cloud_consent_version is null and cloud_consented_at is null)
        or (cloud_consent_version is not null and cloud_consented_at is not null)
    )
);
CREATE TABLE "ai_run_stages" (
    id text primary key,
    run_id text not null references ai_runs(id) on delete cascade,
    stage_kind text not null check (
        length(stage_kind) between 1 and 64
        and stage_kind glob '[A-Za-z]*'
        and stage_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    attempt integer not null check(attempt >= 1),
    status text not null check(status in (
        'queued', 'running', 'succeeded', 'failed', 'canceled', 'discarded'
    )),
    input_hash text check(input_hash is null or length(input_hash) = 64),
    output_hash text check(output_hash is null or length(output_hash) = 64),
    input_tokens integer check(input_tokens is null or input_tokens >= 0),
    output_tokens integer check(output_tokens is null or output_tokens >= 0),
    duration_ms integer check(duration_ms is null or duration_ms >= 0),
    error_code text,
    error_message text,
    started_at text,
    finished_at text,
    created_at text not null,
    unique(run_id, stage_kind, attempt)
);
CREATE TABLE "ai_scope_items" (
    id text primary key,
    run_id text not null references ai_runs(id) on delete cascade,
    ordinal integer not null check(ordinal >= 0),
    item_kind text not null check (
        length(item_kind) between 1 and 64
        and item_kind glob '[A-Za-z]*'
        and item_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    object_id text not null,
    parent_object_id text,
    content_sha256 text,
    object_revision integer,
    snapshot_hash text not null check(length(snapshot_hash) = 64),
    created_at text not null,
    unique(run_id, ordinal),
    unique(run_id, item_kind, object_id),
    check(content_sha256 is null or length(content_sha256) = 64),
    check(object_revision is null or object_revision >= 0)
);
CREATE TABLE "project_items" (
    project_id text not null references research_projects(id) on delete cascade,
    item_kind text not null default 'source' check (
        length(item_kind) between 1 and 64
        and item_kind glob '[A-Za-z]*'
        and item_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    item_id text not null check (length(trim(item_id)) > 0),
    added_at text not null,
    primary key(project_id, item_kind, item_id)
);
CREATE TABLE "ai_candidates" (
    id text primary key,
    run_id text not null unique references ai_runs(id) on delete restrict,
    evidence_bundle_id text not null references ai_evidence_bundles(id) on delete restrict,
    candidate_kind text not null check (
        length(candidate_kind) between 1 and 64
        and candidate_kind glob '[A-Za-z]*'
        and candidate_kind not glob '*[^A-Za-z0-9_.:-]*'
    ),
    schema_version integer not null check(schema_version >= 1),
    current_revision integer not null default 1 check(current_revision >= 1),
    review_state text not null default 'unreviewed' check(review_state in (
        'unreviewed', 'edited', 'deferred', 'needs_more_evidence',
        'accepted_unchanged', 'accepted_after_edit', 'rejected'
    )),
    validation_status text not null check(validation_status = 'valid'),
    original_payload_hash text not null check(length(original_payload_hash) = 64),
    created_at text not null,
    updated_at text not null
);
CREATE TABLE agent_workspace_instruction_trust (
    resource_id text primary key,
    revision integer not null check (revision between 1 and 9007199254740991),
    granted integer not null check (granted in (0, 1)),
    canonical_path text not null,
    device text not null,
    inode text not null,
    updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE agent_git_workspaces (
    id text primary key,
    resource_id text not null,
    repository_root text not null,
    worktree_path text not null unique,
    revision text not null,
    state text not null default 'active' check(state in ('active','released','recovery_required')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    released_at text
);
CREATE TABLE agent_execution_workspaces (
    conversation_id text not null,
    request_id text not null,
    turn_id text not null unique,
    context_snapshot_id text not null,
    resource_id text not null,
    lease_id text not null unique,
    manifest_hash text not null check (length(manifest_hash) = 64),
    manifest_json text not null check (json_valid(manifest_json)),
    policy text not null default 'offline_workspace_v1' check (policy = 'offline_workspace_v1'),
    state text not null default 'prepared' check (state in ('prepared', 'approved', 'revoked')),
    primary key (conversation_id, request_id),
    foreign key (conversation_id, request_id) references agent_submissions(conversation_id, request_id) on delete cascade
);
CREATE TABLE agent_workspace_discards (
    operation_id text primary key,
    conversation_id text not null,
    request_id text not null,
    turn_id text not null,
    context_snapshot_id text not null,
    resource_id text not null,
    lease_id text not null unique,
    environment_id text not null,
    manifest_hash text not null check(length(manifest_hash) = 64),
    inventory_hash text not null check(length(inventory_hash) = 64),
    state text not null default 'pending' check(state in ('pending','complete')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    completed_at text,
    unique(conversation_id, request_id),
    check((state = 'pending' and completed_at is null) or
          (state = 'complete' and completed_at is not null))
);
CREATE TABLE agent_deleted_workspace_gc (
    operation_id text not null,
    conversation_id text not null,
    turn_id text not null,
    resource_id text not null,
    lease_id text not null,
    primary key (operation_id, lease_id)
);
CREATE TABLE agent_change_sets (
    id text primary key,
    conversation_id text not null,
    request_id text not null,
    turn_id text not null,
    context_snapshot_id text not null,
    resource_id text not null,
    lease_id text not null,
    manifest_hash text not null check(length(manifest_hash) = 64),
    inventory_hash text not null check(length(inventory_hash) = 64),
    schema_version integer not null check(schema_version = 1),
    status text not null default 'pending' check(status in
        ('pending','rejected','applying','applied','conflict','recovery_required','undone')),
    created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    baseline_json text not null default 'null' check(json_valid(baseline_json)),
    unique(conversation_id, request_id, lease_id, inventory_hash)
);
CREATE TABLE agent_workspace_file_deliveries (
    id integer primary key autoincrement,
    conversation_id text not null,
    request_id text not null,
    resource_id text not null,
    settled integer not null default 0 check(settled in (0,1)),
    unique(conversation_id, request_id),
    foreign key(conversation_id, request_id)
        references agent_execution_workspaces(conversation_id, request_id) on delete cascade
);
CREATE TABLE agent_workspace_delivery_proofs (
    delivery_id text primary key check(length(delivery_id)=36),
    conversation_id text not null check(length(conversation_id)=36),
    request_id text not null check(length(request_id)=36),
    turn_id text not null check(length(turn_id)=36),
    context_snapshot_id text not null check(length(context_snapshot_id)=36),
    resource_id text not null,
    lease_id text not null check(length(lease_id)=36),
    manifest_hash text not null check(length(manifest_hash)=64),
    proof_json text not null check(json_valid(proof_json)),
    unique(conversation_id, request_id, lease_id)
);
CREATE TABLE agent_workspace_delivery_tool_calls (
    delivery_id text primary key references agent_workspace_delivery_proofs(delivery_id) on delete cascade,
    item_id text not null check(length(item_id)=36),
    call_id text not null check(length(call_id)=36),
    unique(call_id)
);
CREATE TABLE agent_workspace_delivery_results (
    delivery_id text primary key references agent_workspace_delivery_tool_calls(delivery_id) on delete cascade,
    result_item_id text not null unique check(length(result_item_id)=36)
);
CREATE TABLE agent_workspace_generations (
    conversation_id text not null,
    request_id text not null,
    generation integer not null check(generation between 1 and 2147483647),
    turn_id text not null,
    context_snapshot_id text not null,
    resource_id text not null,
    lease_id text not null unique,
    manifest_hash text not null check(length(manifest_hash)=64),
    manifest_json text not null check(json_valid(manifest_json)),
    predecessor_delivery_id text not null unique references agent_workspace_delivery_results(delivery_id) on delete cascade,
    state text not null default 'preparing' check(state in ('preparing','prepared','approved','revoked')),
    primary key(conversation_id,request_id,generation),
    foreign key(conversation_id,request_id) references agent_submissions(conversation_id,request_id) on delete cascade
);
CREATE INDEX research_projects_created_at_idx
             on research_projects(created_at desc);
CREATE INDEX item_creators_item_idx on item_creators(item_id, position);
CREATE INDEX attachments_item_idx on attachments(item_id);
CREATE INDEX import_results_job_idx on import_results(job_id);
CREATE INDEX source_anchors_attachment_page_idx on source_anchors(attachment_id, page_index);
CREATE INDEX annotations_anchor_idx on annotations(anchor_id);
CREATE INDEX identifiers_item_idx on identifiers(item_id);
CREATE INDEX identifiers_normalized_idx on identifiers(kind, normalized_value);
CREATE INDEX metadata_candidates_item_idx on metadata_candidates(item_id, created_at desc);
CREATE INDEX merge_operations_items_idx on merge_operations(survivor_item_id, merged_item_id);
CREATE INDEX claims_project_idx on claims(project_id, created_at desc);
CREATE INDEX evidence_links_claim_idx on evidence_links(claim_id, created_at);
CREATE INDEX evidence_links_anchor_idx on evidence_links(anchor_id);
CREATE INDEX metadata_candidates_import_result_idx
    on metadata_candidates(import_result_id);
CREATE INDEX manuscripts_project_updated_idx
    on manuscripts(project_id, updated_at desc);
CREATE INDEX manuscript_files_kind_idx
    on manuscript_files(manuscript_id, file_kind, relative_path);
CREATE UNIQUE INDEX manuscript_one_active_compile_idx
    on manuscript_compile_runs(manuscript_id)
    where status in ('queued', 'running');
CREATE INDEX manuscript_compile_runs_recent_idx
    on manuscript_compile_runs(manuscript_id, created_at desc);
CREATE INDEX manuscript_compile_diagnostics_run_idx
    on manuscript_compile_diagnostics(run_id, position);
CREATE INDEX manuscript_recovery_updated_idx
    on manuscript_recovery_drafts(updated_at);
CREATE INDEX note_pages_parent_position_idx on note_pages(parent_page_id, position);
CREATE INDEX note_pages_status_updated_idx on note_pages(status, updated_at desc);
CREATE INDEX note_blocks_page_position_idx on note_blocks(page_id, parent_block_id, position);
CREATE INDEX note_blocks_reading_status_idx on note_blocks(scope_kind, status, updated_at desc);
CREATE INDEX note_links_target_idx on note_links(target_kind, target_id, created_at);
CREATE UNIQUE INDEX note_links_identity_idx on note_links(
    source_page_id,
    coalesce(source_block_id, ''),
    target_kind,
    target_id,
    relation_type
);
CREATE INDEX note_revisions_page_idx on note_revisions(page_id, page_revision desc);
CREATE UNIQUE INDEX note_child_page_active_target_idx
on note_blocks(json_extract(content_json, '$.targetId'))
where scope_kind = 'page' and block_type = 'childPage' and status = 'active';
CREATE INDEX note_revision_assets_content_idx
    on note_revision_assets(content_sha256);
CREATE INDEX content_object_gc_due_idx
    on content_object_gc_candidates(not_before, content_sha256);
CREATE INDEX structured_reading_units_scope_idx
    on structured_reading_units(project_id, paper_id, updated_at desc);
CREATE INDEX reading_unit_evidence_anchor_idx
    on reading_unit_evidence_links(anchor_id);
CREATE INDEX terms_normalized_idx on terms(normalized_text, language);
CREATE INDEX concept_terms_term_idx on concept_terms(term_id, concept_id);
CREATE UNIQUE INDEX concept_terms_one_preferred_idx
    on concept_terms(concept_id) where relation_kind = 'preferred';
CREATE INDEX term_usages_concept_idx on term_usages(concept_id, created_at desc);
CREATE INDEX term_usages_anchor_idx on term_usages(anchor_id);
CREATE INDEX definition_claims_concept_idx on definition_claims(concept_id, updated_at desc);
CREATE INDEX definition_claim_evidence_anchor_idx
    on definition_claim_evidence_links(anchor_id);
CREATE INDEX research_object_revisions_object_idx
    on research_object_revisions(object_kind, object_id, revision desc);
CREATE INDEX relation_assertion_evidence_anchor_idx
    on relation_assertion_evidence_links(anchor_id);
CREATE INDEX concept_identity_events_survivor_idx
    on concept_identity_events(survivor_concept_id, created_at desc);
CREATE INDEX concept_identity_mappings_canonical_idx
    on concept_identity_mappings(canonical_concept_id, created_at desc);
CREATE INDEX concept_identity_relation_impacts_relation_idx
    on concept_identity_relation_impacts(relation_assertion_id, event_id);
CREATE INDEX reference_records_paper_idx
    on reference_records(citing_paper_id, updated_at desc);
CREATE INDEX reference_records_identity_idx
    on reference_records(identity_state, matched_item_id);
CREATE INDEX evidence_matrices_project_idx
    on evidence_matrices(project_id, updated_at desc);
CREATE INDEX evidence_matrix_cells_matrix_idx
    on evidence_matrix_cells(matrix_id, paper_id, dimension_id);
CREATE INDEX derived_research_views_project_idx
    on derived_research_views(project_id, view_kind, updated_at desc);
CREATE INDEX ai_evidence_inspections_candidate_idx
    on ai_evidence_inspections(candidate_id, candidate_revision, viewed_at desc);
CREATE INDEX ai_overview_retry_candidate_idx on ai_overview_retry_runs(candidate_id, base_revision);
CREATE INDEX ai_attention_feedback_candidate_idx
    on ai_attention_feedback(candidate_id, candidate_revision, suggestion_id, created_at);
CREATE INDEX ai_suggestion_item_decisions_candidate_idx
    on ai_suggestion_item_decisions(candidate_id, candidate_revision, suggestion_id, created_at);
CREATE INDEX ai_matrix_synthesis_inputs_cell_idx
    on ai_matrix_synthesis_input_cells(cell_id, cell_revision);
CREATE INDEX ai_citation_assessments_candidate_idx
    on ai_citation_assessments(
        candidate_id, candidate_revision, statement_id,
        evidence_item_id, assessment_revision desc
    );
CREATE INDEX reading_states_item_id_idx on reading_states(item_id);
CREATE INDEX llm_model_routes_provider_idx on llm_model_routes(provider_id);
CREATE INDEX ai_overview_confirmation_batches_candidate_idx
    on ai_overview_confirmation_batches(candidate_id, candidate_revision, created_at desc);
CREATE INDEX structured_reading_units_active_scope_idx
    on structured_reading_units(project_id, paper_id, unit_kind, updated_at desc)
    where reverted_at is null;
CREATE INDEX ai_paper_review_confirmation_batches_paper_idx
    on ai_paper_review_confirmation_batches(paper_id, created_at desc);
CREATE INDEX bibliographic_items_created_at_idx on bibliographic_items(created_at desc);
CREATE INDEX bibliographic_items_trashed_at_idx on bibliographic_items(trashed_at);
CREATE INDEX paper_ai_reading_sessions_paper_idx
    on paper_ai_reading_sessions(paper_id, updated_at desc);
CREATE INDEX ai_docling_evidence_context_run_idx
    on ai_docling_evidence_context_items(parse_run_id);
CREATE UNIQUE INDEX ai_candidate_summary_versions_selected_idx
    on ai_candidate_summary_versions(candidate_id, candidate_revision)
    where is_selected = 1 and discarded_at is null;
CREATE INDEX ai_candidate_summary_versions_candidate_idx
    on ai_candidate_summary_versions(candidate_id, candidate_revision, version);
CREATE INDEX paper_ai_reading_turns_session_idx
    on paper_ai_reading_turns(session_id, ordinal);
CREATE UNIQUE INDEX embedding_index_one_active_idx
    on embedding_index_generations(namespace, embedding_space_id)
    where status = 'active';
CREATE INDEX embedding_reconciliation_status_idx
    on embedding_reconciliation_runs(status, started_at desc);
CREATE INDEX embedding_generation_leases_expiry_idx
    on embedding_generation_leases(index_generation_id, expires_at);
CREATE INDEX semantic_representations_subject_idx
    on semantic_representations(subject_kind, subject_id, subject_revision desc);
CREATE INDEX semantic_representations_hash_idx
    on semantic_representations(input_sha256, representation_kind, render_version);
CREATE INDEX embedding_records_status_idx
    on embedding_records(status, embedding_space_id, updated_at);
CREATE INDEX embedding_records_generation_idx
    on embedding_records(index_generation_id, status, lance_row_id);
CREATE INDEX embedding_outbox_queue_idx
    on embedding_outbox_jobs(status, created_at);
CREATE INDEX paper_context_snapshots_paper_idx
    on paper_context_snapshots(paper_id, created_at desc);
CREATE INDEX paper_context_items_parse_run_idx
    on paper_context_items(parse_run_id, context_item_id);
CREATE INDEX paper_analysis_workflows_paper_idx
    on paper_analysis_workflows(paper_id, created_at desc);
CREATE INDEX paper_analysis_turns_workflow_idx
    on paper_analysis_turns(workflow_id, ordinal);
CREATE INDEX paper_analysis_attempts_turn_idx
    on paper_analysis_turn_attempts(turn_id, attempt desc);
CREATE INDEX relation_assertions_project_idx
    on relation_assertions(project_id, updated_at desc);
CREATE INDEX relation_assertions_subject_idx
    on relation_assertions(subject_kind, subject_id, updated_at desc);
CREATE INDEX relation_assertions_object_idx
    on relation_assertions(object_kind, object_id, updated_at desc);
CREATE INDEX paper_concept_assertions_paper_idx
    on paper_concept_assertions(paper_id, updated_at desc);
CREATE INDEX paper_concept_assertions_concept_idx
    on paper_concept_assertions(concept_id, updated_at desc);
CREATE INDEX concept_retrieval_traces_created_idx
    on concept_retrieval_traces(created_at desc);
CREATE INDEX concept_retrieval_seeds_trace_idx
    on concept_retrieval_trace_seeds(trace_id, ordinal);
CREATE INDEX concept_retrieval_edges_trace_idx
    on concept_retrieval_trace_edges(trace_id, ordinal);
CREATE INDEX concept_retrieval_sources_trace_idx
    on concept_retrieval_trace_sources(trace_id, selected, ordinal);
CREATE UNIQUE INDEX paper_ai_reading_turn_trace_idx
    on paper_ai_reading_turns(concept_retrieval_trace_id)
    where concept_retrieval_trace_id is not null;
CREATE INDEX concept_algorithm_runs_kind_created_idx
    on concept_algorithm_runs(algorithm_kind, created_at desc);
CREATE INDEX concept_evolution_results_concept_idx
    on concept_evolution_results(concept_id, issued_year, ordinal);
CREATE INDEX paper_foundation_similarity_left_idx
    on paper_foundation_similarity_results(left_paper_id, weighted_jaccard desc);
CREATE INDEX paper_foundation_similarity_right_idx
    on paper_foundation_similarity_results(right_paper_id, weighted_jaccard desc);
CREATE INDEX collection_relations_target_idx on collection_relations(target_id);
CREATE INDEX collection_relations_type_idx on collection_relations(type_id);
CREATE INDEX collection_memberships_collection_idx on collection_memberships(collection_id, item_id);
CREATE INDEX item_relation_assignments_relation_idx on item_relation_assignments(relation_id, item_id);
CREATE INDEX agent_change_set_files_before_idx on agent_change_set_files(before_sha256);
CREATE INDEX agent_change_set_files_after_idx on agent_change_set_files(after_sha256);
CREATE UNIQUE INDEX agent_proposal_applications_active_idx
    on agent_proposal_applications(change_set_id)
    where status in ('prepared','applying','recovery_required');
CREATE INDEX agent_proposal_applications_recovery_idx
    on agent_proposal_applications(status, updated_at, id);
CREATE INDEX agent_proposal_undos_original_idx on agent_proposal_undos(original_operation_id,operation_id);
CREATE INDEX agent_fork_turn_sources_origin on agent_fork_turn_sources(source_conversation_id);
CREATE INDEX agent_submission_images_hash_idx on agent_submission_images(content_sha256);
CREATE INDEX agent_compactions_conversation_idx
    on agent_compactions(conversation_id, created_at desc, id desc);
CREATE INDEX agent_subtasks_parent_idx on agent_subtasks(parent_conversation_id, created_at desc);
CREATE INDEX agent_legacy_ai_run_bindings_conversation_idx
    on agent_legacy_ai_run_bindings(conversation_id, created_at desc);
CREATE INDEX agent_legacy_ai_run_bindings_terminal_idx
    on agent_legacy_ai_run_bindings(terminal_status, created_at desc);
CREATE INDEX agent_legacy_ai_run_bindings_candidate_idx
    on agent_legacy_ai_run_bindings(candidate_id);
CREATE INDEX agent_paper_reading_legacy_turns_conversation_idx
    on agent_paper_reading_legacy_turns(conversation_id, ordinal);
CREATE INDEX agent_responses_window_bindings_window_idx
    on agent_responses_window_bindings(window_id);
CREATE INDEX agent_compact_hook_contexts_window on agent_compact_hook_contexts(conversation_id,window_id,boundary_seq);
CREATE INDEX reading_note_sources_paper_page_idx on reading_note_sources(paper_id_snapshot,page_index);
CREATE INDEX reading_note_sources_current_anchor_idx on reading_note_sources(current_anchor_id);
CREATE INDEX agent_context_checkpoints_history
    on agent_context_checkpoints(conversation_id, source_watermark, id);
CREATE INDEX agent_hook_spill_artifacts_source on agent_hook_spill_artifacts(source_conversation_id,source_window_id,turn_id);
CREATE INDEX agent_hook_spill_grants_artifact on agent_hook_spill_grants(artifact_id);
CREATE INDEX ai_review_decisions_candidate_idx on ai_review_decisions(candidate_id, created_at desc);
CREATE INDEX reading_unit_template_fields_identity_idx on reading_unit_template_fields(portrait_candidate_id, field_id);
CREATE INDEX ai_overview_field_confirmations_candidate_idx on ai_overview_field_confirmations(candidate_id, field_kind, created_at desc);
CREATE INDEX word_explanations_attachment_idx on word_explanations(attachment_id, content_sha256);
CREATE INDEX agent_evidence_images_content on agent_evidence_images(content_sha256);
CREATE INDEX agent_note_review_receipts_proposal on agent_note_review_receipts(conversation_id,proposal_id);
CREATE UNIQUE INDEX nal_annotation_concept on nal_annotations(concept_id,note_page_id) where concept_id is not null;
CREATE UNIQUE INDEX nal_annotation_statement on nal_annotations(statement_id,note_page_id) where statement_id is not null;
CREATE INDEX concepts_updated_idx on concepts(updated_at desc);
CREATE INDEX concepts_name_lookup on concepts(trim(label));
CREATE UNIQUE INDEX nal_single_concept_note on nal_annotations(concept_id) where concept_id is not null;
CREATE UNIQUE INDEX nal_single_statement_note on nal_annotations(statement_id) where statement_id is not null;
CREATE INDEX agent_journal_message_order on agent_journal_records(
    conversation_id,json_extract(payload_json,'$.payload.itemId'),ordinal);
CREATE INDEX structured_resource_receipts_submission on structured_resource_receipts(conversation_id,submission_id,resource_id);
CREATE INDEX note_conflict_resolutions_page_idx on note_conflict_resolutions(page_id);
CREATE INDEX note_page_catalog_recent on note_page_catalog(status, updated_at desc, id);
CREATE INDEX note_page_catalog_category_recent on note_page_catalog(status, category, updated_at desc, id);
CREATE INDEX note_page_catalog_favorites on note_page_catalog(status, is_favorite, favorite_position, id);
CREATE INDEX note_catalog_blocks_tree on note_catalog_blocks(page_id,parent_id,position,block_id);
CREATE INDEX note_catalog_invalid_time on note_page_catalog(status,category,id) where catalog_updated_ms is null;
CREATE INDEX note_catalog_recent_utc on note_page_catalog(status,catalog_updated_ms desc,id);
CREATE INDEX note_catalog_category_recent_utc on note_page_catalog(status,category,catalog_updated_ms desc,id);
CREATE INDEX note_catalog_time_up_all on note_page_catalog(status,catalog_updated_ms,id);
CREATE INDEX note_catalog_time_up_category on note_page_catalog(status,category,catalog_updated_ms,id);
CREATE INDEX note_catalog_time_up_favorite on note_page_catalog(status,is_favorite,catalog_updated_ms,id);
CREATE INDEX note_catalog_time_down_favorite on note_page_catalog(status,is_favorite,catalog_updated_ms desc,id);
CREATE INDEX note_catalog_title_up_all on note_page_catalog(status,catalog_title_key,id);
CREATE INDEX note_catalog_title_up_category on note_page_catalog(status,category,catalog_title_key,id);
CREATE INDEX note_catalog_title_up_favorite on note_page_catalog(status,is_favorite,catalog_title_key,id);
CREATE INDEX note_catalog_title_down_all on note_page_catalog(status,catalog_title_down,id);
CREATE INDEX note_catalog_title_down_category on note_page_catalog(status,category,catalog_title_down,id);
CREATE INDEX note_catalog_title_down_favorite on note_page_catalog(status,is_favorite,catalog_title_down,id);
CREATE INDEX note_catalog_category_up_all on note_page_catalog(status,catalog_category_key,id);
CREATE INDEX note_catalog_category_up_category on note_page_catalog(status,category,catalog_category_key,id);
CREATE INDEX note_catalog_category_up_favorite on note_page_catalog(status,is_favorite,catalog_category_key,id);
CREATE INDEX note_catalog_category_down_all on note_page_catalog(status,catalog_category_down,id);
CREATE INDEX note_catalog_category_down_category on note_page_catalog(status,category,catalog_category_down,id);
CREATE INDEX note_catalog_category_down_favorite on note_page_catalog(status,is_favorite,catalog_category_down,id);
CREATE INDEX note_catalog_source_up_all on note_page_catalog(status,catalog_source_key,id);
CREATE INDEX note_catalog_source_up_category on note_page_catalog(status,category,catalog_source_key,id);
CREATE INDEX note_catalog_source_up_favorite on note_page_catalog(status,is_favorite,catalog_source_key,id);
CREATE INDEX note_catalog_source_down_all on note_page_catalog(status,catalog_source_down,id);
CREATE INDEX note_catalog_source_down_category on note_page_catalog(status,category,catalog_source_down,id);
CREATE INDEX note_catalog_source_down_favorite on note_page_catalog(status,is_favorite,catalog_source_down,id);
CREATE INDEX writing_note_catalog_pending on writing_note_catalog(state,status,manuscript_id,relative_path);
CREATE INDEX writing_note_catalog_id on writing_note_catalog(id) where id is not null;
CREATE INDEX writing_note_catalog_title_up on writing_note_catalog(status,title_key,id) where state='ready';
CREATE INDEX writing_note_catalog_title_down on writing_note_catalog(status,title_down,id) where state='ready';
CREATE INDEX writing_note_catalog_source_up on writing_note_catalog(status,source_key,id) where state='ready';
CREATE INDEX writing_note_catalog_source_down on writing_note_catalog(status,source_down,id) where state='ready';
CREATE INDEX writing_note_catalog_category on writing_note_catalog(status,id) where state='ready';
CREATE INDEX writing_note_catalog_time_up on writing_note_catalog(status,updated_ms,id) where state='ready';
CREATE INDEX writing_note_catalog_time_down on writing_note_catalog(status,updated_ms desc,id) where state='ready';
CREATE INDEX writing_note_catalog_invalid_time on writing_note_catalog(status,id)
 where state='ready' and updated_ms is null;
CREATE INDEX note_catalog_tags_reverse on note_page_tags(tag_id,page_id);
CREATE INDEX note_catalog_projects_reverse on project_note_pages(page_id,project_id);
CREATE INDEX note_catalog_creators_reverse on item_creators(creator_id,item_id);
CREATE INDEX note_catalog_attachment_reverse on reading_note_sources(attachment_id_snapshot,page_id);
CREATE INDEX agent_search_messages_order on agent_messages(conversation_id,start_ordinal);
CREATE UNIQUE INDEX agent_reasoning_parts_identity
    on agent_reasoning_parts(conversation_id,item_id,summary_index);
CREATE INDEX agent_compact_session_start_conversation_order
    on agent_compact_session_start(conversation_id, ordinal);
CREATE INDEX agent_stop_hook_admissions_conversation_turn
    on agent_stop_hook_admissions(conversation_id,turn_id,boundary_seq);
CREATE INDEX literature_cleanup_rows_guard on literature_cleanup_rows(table_name,row_key);
CREATE INDEX knowledge_map_references_target_idx on knowledge_map_references(kind, target_id);
CREATE INDEX plugin_operation_receipts_age on plugin_operation_receipts (plugin_id, created_at);
CREATE INDEX agent_paper_analysis_bindings_paper_idx
    on agent_paper_analysis_bindings(paper_id, created_at desc);
CREATE INDEX agent_paper_analysis_bindings_conversation_idx
    on agent_paper_analysis_bindings(conversation_id);
CREATE INDEX agent_paper_analysis_submissions_conversation_idx
    on agent_paper_analysis_submissions(conversation_id, created_at desc);
CREATE INDEX agent_paper_analysis_submissions_terminal_idx
    on agent_paper_analysis_submissions(terminal_status, updated_at);
CREATE INDEX agent_paper_reading_history_migrations_paper_idx
    on agent_paper_reading_history_migrations(paper_id);
CREATE INDEX agent_paper_reading_legacy_sessions_paper_idx
    on agent_paper_reading_legacy_sessions(paper_id, updated_at desc);
CREATE INDEX agent_paper_submission_scopes_paper_idx
    on agent_paper_submission_scopes(paper_id, conversation_id);
CREATE INDEX ai_evidence_items_anchor_idx on ai_evidence_items(anchor_id);
CREATE INDEX ai_candidate_recovery_audits_run_idx
    on ai_candidate_recovery_audits(run_id, recovered_at);
CREATE INDEX browser_capture_items_item_idx on browser_capture_items(item_id);
CREATE INDEX browser_capture_attachments_item_idx on browser_capture_attachments(item_id);
CREATE INDEX browser_capture_attachments_attachment_idx
    on browser_capture_attachments(attachment_id);
CREATE INDEX docling_parse_runs_attachment_created_idx
    on docling_parse_runs(attachment_id, created_at desc);
CREATE INDEX docling_parse_runs_item_created_idx
    on docling_parse_runs(item_id, created_at desc);
CREATE INDEX citation_bindings_key_idx
    on citation_bindings(manuscript_id, citation_key);
CREATE INDEX agent_conversation_bindings_resource_idx
    on agent_conversation_bindings(resource_kind, resource_id, conversation_id);
CREATE INDEX agent_conversation_forks_parent on agent_conversation_forks(parent_id);
CREATE INDEX ai_runs_status_created_idx on ai_runs(status, created_at desc);
CREATE INDEX ai_runs_provider_created_idx on ai_runs(provider_id, created_at desc);
CREATE INDEX ai_run_stages_run_idx on ai_run_stages(run_id, created_at, attempt);
CREATE INDEX ai_scope_items_run_idx on ai_scope_items(run_id, ordinal);
CREATE INDEX project_items_item_idx on project_items(item_id);
CREATE INDEX project_items_kind_item_idx on project_items(item_kind, item_id);
CREATE INDEX ai_candidates_review_idx on ai_candidates(review_state, updated_at desc);
CREATE INDEX agent_git_workspaces_resource_idx
    on agent_git_workspaces(resource_id, created_at desc, id desc);
CREATE INDEX agent_change_sets_history_idx
    on agent_change_sets(conversation_id, resource_id, created_at desc, id desc);
CREATE INDEX agent_workspace_file_deliveries_pending
    on agent_workspace_file_deliveries(resource_id, settled, id);
CREATE UNIQUE INDEX agent_workspace_generation_active
on agent_workspace_generations(conversation_id,request_id)
where state!='revoked';
CREATE VIEW reading_note_tags as select s.block_id,t.tag_id from reading_note_sources s join note_page_tags t on t.page_id=s.page_id;
CREATE VIEW project_reading_notes as select s.block_id,t.project_id,t.added_at from reading_note_sources s join project_note_pages t on t.page_id=s.page_id;
CREATE VIEW content_object_references as
select content_sha256, 'attachment' as owner_kind, id as owner_id, 'content' as role from attachments
union all select content_sha256,'source_anchor',id,'source' from source_anchors
union all select content_sha256,'note_block',block_id,'live_note_asset' from note_block_assets
union all select content_sha256,'note_revision',revision_id,'history_asset' from note_revision_assets
union all select content_sha256,'manuscript_compile_artifact',id,'compile_artifact' from manuscript_compile_artifacts where content_sha256 is not null
union all select content_sha256,'docling_parse_run',id,'structured_pdf_parse' from docling_parse_runs
union all select image_content_sha256,'paper_ai_reading_turn_context',id,'paper_image' from paper_ai_reading_turn_context_items where image_content_sha256 is not null
union all select image_content_sha256,'ai_docling_evidence_context',evidence_item_id,'paper_image' from ai_docling_evidence_context_items where image_content_sha256 is not null
union all select image_content_sha256,'paper_context_snapshot',snapshot_id||':'||context_item_id,'paper_image' from paper_context_items where image_content_sha256 is not null
union all select before_sha256,'agent_change_set',change_set_id,'before' from agent_change_set_files where before_sha256 is not null
union all select after_sha256,'agent_change_set',change_set_id,'after' from agent_change_set_files where after_sha256 is not null
union all select content_sha256,'reading_note_source',page_id,'source' from reading_note_sources
union all select content_sha256,'agent_hook_spill_artifact',id,'history_asset' from agent_hook_spill_artifacts
union all select e.content_sha256,'agent_evidence_image',e.id,case when e.draft_held=1 then 'agent_draft' else 'history_asset' end
from agent_evidence_images e where e.draft_held=1
 or exists(select 1 from agent_submissions s,json_each(s.input_json,'$.userInput') i where json_extract(i.value,'$.image.captureId')=e.id)
 or exists(select 1 from agent_steering_resources s,json_each(s.input_json) i where json_extract(i.value,'$.image.captureId')=e.id)
 or exists(select 1 from agent_input_queues q,json_each(q.snapshot_json,'$.inputs') i,json_each(i.value,'$.userInput') r where json_extract(r.value,'$.image.captureId')=e.id)
 or exists(select 1 from agent_input_queue_receipts q,json_tree(q.command_json) i where i.key='captureId' and i.value=e.id)
 or exists(select 1 from agent_input_queue_receipts q,json_tree(q.result_json) i where i.key='captureId' and i.value=e.id)
union all select content_sha256,'agent_note_patch',conversation_id||':'||page_id,'candidate_asset' from agent_note_patch_assets
union all select content_sha256,'hbs_note_baseline',page_id,'candidate_asset' from hbs_note_baseline_assets
union all select content_sha256,'hbs_preservation',kind||':'||resource_id,'candidate_asset' from hbs_preservation_assets;
CREATE VIEW note_catalog_projection_values as
select b.id as block_id,b.page_id,b.parent_block_id as parent_id,b.position,result.value as projection
from note_blocks b cross join json_each(json_array(
 ra_note_block_projection_v1(b.block_type,b.props_json,b.content_json))) result
where b.scope_kind='page' and b.status='active';
CREATE VIEW note_catalog_block_values as
select block_id,page_id,parent_id,position,json_extract(projection,'$.text') as search_text,
 json_extract(projection,'$.firstLine') as first_line,json_extract(projection,'$.foldedText') as folded_text
from note_catalog_projection_values where json_extract(projection,'$.errorCode') is null;
CREATE VIEW note_catalog_projection_error_values as
select block_id,page_id,json_extract(projection,'$.errorCode') as error_code,
 json_extract(projection,'$.cause') as cause
from note_catalog_projection_values where json_extract(projection,'$.errorCode') is not null;
CREATE VIEW note_catalog_title_values as
select p.id as page_id,coalesce((
 with recursive tree(block_id,path,first_line) as (
  select b.block_id,printf('%020d',b.position) || ':' || hex(b.block_id),b.first_line
  from note_catalog_blocks b where b.page_id=p.id and (b.parent_id is null or not exists(
   select 1 from note_catalog_blocks parent where parent.page_id=p.id and parent.block_id=b.parent_id))
  union all
  select b.block_id,t.path || '/' || printf('%020d',b.position) || ':' || hex(b.block_id),b.first_line
  from tree t cross join note_catalog_blocks b on b.parent_id=t.block_id where b.page_id=p.id
 ) select first_line from tree where first_line<>'' order by path limit 1
),'') as body_title from note_pages p;
CREATE VIEW note_page_catalog_values as
select p.id,
 case when s.block_id is null then p.title else ra_note_display_title_v1(coalesce(c.body_title,''),s.quote_exact,p.title) end as title,
 case when s.note_type='highlight' or (s.note_type='annotation' and trim(s.quote_exact,' ' || char(9,10,11,12,13,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))<>'') then 'dependent' else 'independent' end as category,
 s.block_id as source_id,
 case when s.block_id is not null then s.paper_title_snapshot else coalesce((select group_concat(label,' · ') from (
  select json_extract(l.target_snapshot_json,'$.labelSnapshot') as label from note_links l
  where l.source_page_id=p.id and l.target_kind in ('paper','manuscript')
   and coalesce(json_extract(l.target_snapshot_json,'$.labelSnapshot'),'')<>'' order by l.created_at,l.id
 )),'') end as source_label,
 p.updated_at,p.status,
 case when s.note_type='highlight' or (s.note_type='annotation' and trim(s.quote_exact,' ' || char(9,10,11,12,13,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))<>'') then 0 else p.is_favorite end as is_favorite,
 coalesce(f.position,9223372036854775807) as favorite_position,p.revision
from note_pages p left join reading_note_sources s on s.page_id=p.id
 left join note_catalog_title_cache c on c.page_id=p.id left join note_favorite_order f on f.page_id=p.id;
CREATE VIEW writing_note_catalog_file_values as
 select f.manuscript_id,f.relative_path,f.sha256 as source_hash,
  ra_writing_note_title_v1(f.relative_path) as title,m.title as source_label,m.status,
  f.modified_at as updated_at,ra_note_utc_millis_v1(f.modified_at) as updated_ms,
  ra_note_sort_key_v1(ra_writing_note_title_v1(f.relative_path)) as title_key,
  ra_note_sort_key_v1(m.title) as source_key,
  ra_note_fold_v1(ra_writing_note_title_v1(f.relative_path) || ' ' || m.title) as metadata_text
 from manuscript_files f join manuscripts m on m.id=f.manuscript_id
 where lower(substr(f.relative_path,-7))='.ranote';
CREATE VIEW note_catalog_metadata_text_values as
select page_id,search_text,ra_note_fold_v1(search_text) as folded_text from (
 select c.id as page_id,
 c.title || ' ' || c.source_label || ' ' || coalesce(s.quote_exact,'') || ' ' || coalesce((
  select target_id from note_links where source_page_id=c.id and source_block_id is null and target_kind='paper'
  and relation_type='derived_from' order by created_at,id limit 1),'') || ' ' || coalesce((
  select group_concat(t.name,' ') from note_page_tags x join tags t on t.id=x.tag_id where x.page_id=c.id),'') || ' ' || coalesce((
  select group_concat(r.title,' ') from project_note_pages x join research_projects r on r.id=x.project_id where x.page_id=c.id),'') || ' ' || coalesce((
  select group_concat(case when a.literal_name<>'' then a.literal_name else trim(a.family_name || ' ' || a.given_name) end,' ')
  from item_creators x join creators a on a.id=x.creator_id where x.item_id=s.paper_id_snapshot),'') || ' ' ||
 case when s.block_id is null then '' when p.id is null then 'unavailable' when p.trashed_at is not null then 'paper_in_trash'
  when s.current_anchor_id is null then 'page_only' when a.content_sha256<>s.content_sha256 then 'needs_relocation'
  when s.note_type='page_note' then 'page_only' else 'exact' end as search_text
 from note_page_catalog c left join reading_note_sources s on s.page_id=c.id
 left join bibliographic_items p on p.id=s.paper_id_snapshot left join attachments a on a.id=s.attachment_id_snapshot
);
CREATE VIEW agent_items as
select r.conversation_id,r.ordinal,r.schema_version,
    case json_extract(r.payload_json,'$.payload.type')
        when 'storedTextSlice' then json_remove(json_set(r.payload_json,
            '$.payload.type','textDelta',
            '$.payload.text',cast(substr(cast(m.body as blob),
                json_extract(r.payload_json,'$.payload.byteOffset')+1,
                json_extract(r.payload_json,'$.payload.byteLength')) as text)),
            '$.payload.byteOffset','$.payload.byteLength')
        when 'storedReasoningSlice' then json_remove(json_set(r.payload_json,
            '$.payload.type','reasoningSummaryDelta',
            '$.payload.text',cast(substr(cast(m.body as blob),
                json_extract(r.payload_json,'$.payload.byteOffset')+1,
                json_extract(r.payload_json,'$.payload.byteLength')) as text)),
            '$.payload.byteOffset','$.payload.byteLength')
        when 'storedItemAccepted' then json_set(r.payload_json,
            '$.payload.type','itemAccepted',
            '$.payload.text',case when m.completed=1
                and m.turn_id=json_extract(r.payload_json,'$.payload.turnId')
                then m.body end)
        else r.payload_json end as payload_json
from agent_journal_records r
left join agent_messages m on m.conversation_id=r.conversation_id
    and m.item_id=json_extract(r.payload_json,'$.payload.itemId');
CREATE VIEW agent_search_events as
select conversation_id,ordinal,
    json_extract(payload_json,'$.payload.type') as event_type,
    json_extract(payload_json,'$.payload.itemId') as item_id,
    json_extract(payload_json,'$.payload.turnId') as turn_id,
    json_extract(payload_json,'$.payload.kind.type') as role,
    case when json_type(payload_json,'$.payload.text')='text'
        then json_extract(payload_json,'$.payload.text') end as body
from agent_items
where schema_version=1 and json_extract(payload_json,'$.schemaVersion')=1
    and json_extract(payload_json,'$.conversationId')=conversation_id
    and json_extract(payload_json,'$.seq')=ordinal+1
    and json_type(payload_json,'$.payload.itemId')='text'
    and json_type(payload_json,'$.payload.turnId')='text';
CREATE VIEW agent_search_messages as
select conversation_id,item_id,turn_id,role,start_ordinal,last_ordinal,completed,body,
    item_id as search_key,-1 as part_ordinal
from agent_messages where role<>'reasoningSummary'
union all
select m.conversation_id,m.item_id,m.turn_id,m.role,m.start_ordinal,m.last_ordinal,m.completed,
    cast(substr(cast(m.body as blob),p.start_byte+1,p.len_byte) as text) as body,
    m.item_id || ':' || p.part_ordinal as search_key,p.part_ordinal
from agent_messages m join agent_reasoning_parts p
    on p.conversation_id=m.conversation_id and p.item_id=m.item_id
where m.role='reasoningSummary' and m.completed=1;
CREATE VIEW core_tags_v1 as
select id, name
from tags;
CREATE VIEW core_content_objects_v1 as
select sha256, mime_type, byte_size, created_at
from content_objects;
CREATE VIEW core_projects_v1 as
select id, title, summary, created_at
from research_projects;
CREATE VIEW core_note_pages_v1 as
select id, title, parent_page_id, position, status, is_favorite, revision,
       created_at, updated_at, trashed_at, document_title, schema_version
from note_pages;
CREATE VIEW core_note_blocks_v1 as
select id, scope_kind, page_id, parent_block_id, position, block_type,
       props_json, content_json, plain_text, revision, status, is_favorite,
       created_at, updated_at, trashed_at, schema_version
from note_blocks;
CREATE VIEW core_note_links_v1 as
select id, source_page_id, source_block_id, target_kind, target_id, relation_type,
       target_snapshot_json, created_at
from note_links;
CREATE VIEW core_note_page_tags_v1 as
select page_id, tag_id
from note_page_tags;
CREATE VIEW core_project_note_pages_v1 as
select project_id, page_id, added_at
from project_note_pages;
CREATE VIEW core_project_reading_notes_v1 as
select sources.block_id, pages.project_id, pages.added_at
from reading_note_sources as sources
join project_note_pages as pages on pages.page_id = sources.page_id;
CREATE VIEW core_note_revisions_v1 as
select id, page_id, page_revision, schema_version, document_json, reason,
       created_at, is_pinned
from note_revisions;
CREATE VIEW core_note_block_assets_v1 as
select block_id, content_sha256, display_name, mime_type, created_at
from note_block_assets;
CREATE VIEW core_note_revision_assets_v1 as
select revision_id, content_sha256
from note_revision_assets;
CREATE VIEW core_reading_note_tags_v1 as
select sources.block_id, tags.tag_id
from reading_note_sources as sources
join note_page_tags as tags on tags.page_id = sources.page_id;
CREATE VIEW core_ai_runs_v1 as
select id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version,
       output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,
       max_output_tokens, timeout_ms, cloud_consent_version, cloud_consented_at,
       cancel_requested, input_tokens, output_tokens, cache_hit_tokens, cache_miss_tokens,
       error_code, error_message, created_at, started_at, finished_at, updated_at
from ai_runs;
CREATE VIEW core_ai_scope_items_v1 as
select id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
       object_revision, snapshot_hash, created_at
from ai_scope_items;
CREATE VIEW core_ai_run_stages_v1 as
select id, run_id, stage_kind, attempt, status, input_hash, output_hash, input_tokens,
       output_tokens, duration_ms, error_code, error_message, started_at, finished_at, created_at
from ai_run_stages;
CREATE VIEW core_ai_evidence_bundles_v1 as
select id, run_id, scope_hash, retrieval_config_version, validation_status, created_at
from ai_evidence_bundles;
CREATE VIEW core_ai_candidates_v1 as
select id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision,
       review_state, validation_status, original_payload_hash, created_at, updated_at
from ai_candidates;
CREATE VIEW core_ai_candidate_revisions_v1 as
select id, candidate_id, revision, payload_json, payload_hash, editor_kind, source_run_id,
       parent_revision, change_reason, created_at
from ai_candidate_revisions;
CREATE VIEW core_ai_candidate_summary_versions_v1 as
select id, candidate_id, candidate_revision, version, summary_text, source_kind,
       is_selected, idempotency_key, created_at, discarded_at
from ai_candidate_summary_versions;
CREATE VIEW core_project_members_v1 as
select project_id, item_id, added_at, item_kind
from project_items;
CREATE VIEW agent_internal_conversation_bindings as
select conversation_id from agent_paper_analysis_bindings
union
select conversation_id from agent_legacy_ai_run_bindings;
CREATE VIEW reading_note_source_snapshots as
select block_id, page_id, note_type, current_anchor_id,
       paper_id_snapshot as source_id_snapshot,
       paper_title_snapshot as source_title_snapshot,
       attachment_id_snapshot, content_sha256, page_index, page_label,
       rects_json, quote_exact, quote_prefix, quote_suffix,
       selector_json, locator_version
from reading_note_sources;
CREATE TRIGGER content_object_gc_after_insert
after insert on content_objects
begin
    insert into content_object_gc_candidates (
        content_sha256,
        unreferenced_since,
        not_before,
        reason
    ) values (
        new.sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days'),
        'never_attached'
    ) on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER content_object_gc_attachment_insert
after insert on attachments
begin
    delete from content_object_gc_candidates where content_sha256 = new.content_sha256;
end;
CREATE TRIGGER content_object_gc_attachment_delete
after delete on attachments
when not exists (
    select 1 from content_object_references where content_sha256 = old.content_sha256
)
begin
    insert into content_object_gc_candidates (
        content_sha256, unreferenced_since, not_before, reason
    ) values (
        old.content_sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
        'live_reference_removed'
    ) on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER content_object_gc_source_anchor_insert
after insert on source_anchors
begin
    delete from content_object_gc_candidates where content_sha256 = new.content_sha256;
end;
CREATE TRIGGER content_object_gc_source_anchor_delete
after delete on source_anchors
when not exists (
    select 1 from content_object_references where content_sha256 = old.content_sha256
)
begin
    insert into content_object_gc_candidates (
        content_sha256, unreferenced_since, not_before, reason
    ) values (
        old.content_sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
        'live_reference_removed'
    ) on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER content_object_gc_note_block_asset_insert
after insert on note_block_assets
begin
    delete from content_object_gc_candidates where content_sha256 = new.content_sha256;
end;
CREATE TRIGGER content_object_gc_note_block_asset_delete
after delete on note_block_assets
when not exists (
    select 1 from content_object_references where content_sha256 = old.content_sha256
)
begin
    insert into content_object_gc_candidates (
        content_sha256, unreferenced_since, not_before, reason
    ) values (
        old.content_sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
        'live_reference_removed'
    ) on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER content_object_gc_note_revision_asset_insert
after insert on note_revision_assets
begin
    delete from content_object_gc_candidates where content_sha256 = new.content_sha256;
end;
CREATE TRIGGER content_object_gc_note_revision_asset_delete
after delete on note_revision_assets
when not exists (
    select 1 from content_object_references where content_sha256 = old.content_sha256
)
begin
    insert into content_object_gc_candidates (
        content_sha256, unreferenced_since, not_before, reason
    ) values (
        old.content_sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
        'revision_pruned'
    ) on conflict(content_sha256) do update set
        reason = 'revision_pruned',
        unreferenced_since = excluded.unreferenced_since,
        not_before = excluded.not_before,
        attempt_count = 0,
        last_attempt_at = null,
        last_error_code = null;
end;
CREATE TRIGGER content_object_gc_compile_artifact_insert
after insert on manuscript_compile_artifacts
when new.content_sha256 is not null
begin
    delete from content_object_gc_candidates where content_sha256 = new.content_sha256;
end;
CREATE TRIGGER content_object_gc_compile_artifact_delete
after delete on manuscript_compile_artifacts
when old.content_sha256 is not null and not exists (
    select 1 from content_object_references where content_sha256 = old.content_sha256
)
begin
    insert into content_object_gc_candidates (
        content_sha256, unreferenced_since, not_before, reason
    ) values (
        old.content_sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
        'live_reference_removed'
    ) on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER research_object_revisions_no_update
before update on research_object_revisions
begin
    select raise(abort, 'research object revisions are immutable');
end;
CREATE TRIGGER research_object_revisions_no_delete
before delete on research_object_revisions
begin
    select raise(abort, 'research object revisions are immutable');
end;
CREATE TRIGGER paper_reading_profile_selection_revisions_no_update
before update on paper_reading_profile_selection_revisions
begin
    select raise(abort, 'reading profile selection revisions are immutable');
end;
CREATE TRIGGER concept_identity_events_no_update
before update on concept_identity_events begin
    select raise(abort, 'concept identity events are immutable');
end;
CREATE TRIGGER concept_identity_events_no_delete
before delete on concept_identity_events begin
    select raise(abort, 'concept identity events are immutable');
end;
CREATE TRIGGER concept_identity_relation_impacts_no_update
before update on concept_identity_relation_impacts begin
    select raise(abort, 'concept identity relation impacts are immutable');
end;
CREATE TRIGGER concept_identity_relation_impacts_no_delete
before delete on concept_identity_relation_impacts begin
    select raise(abort, 'concept identity relation impacts are immutable');
end;
CREATE TRIGGER concept_identity_mappings_no_update
before update on concept_identity_mappings begin
    select raise(abort, 'concept identity mappings must be replaced through a new event');
end;
CREATE TRIGGER reference_record_revisions_no_update
before update on reference_record_revisions begin
    select raise(abort, 'reference record revisions are immutable');
end;
CREATE TRIGGER evidence_matrix_revisions_no_update
before update on evidence_matrix_revisions begin
    select raise(abort, 'evidence matrix revisions are immutable');
end;
CREATE TRIGGER evidence_matrix_revisions_no_delete
before delete on evidence_matrix_revisions begin
    select raise(abort, 'evidence matrix revisions are immutable');
end;
CREATE TRIGGER evidence_matrix_cell_revisions_no_update
before update on evidence_matrix_cell_revisions begin
    select raise(abort, 'evidence matrix cell revisions are immutable');
end;
CREATE TRIGGER derived_research_view_revisions_no_update
before update on derived_research_view_revisions begin
    select raise(abort, 'derived research view revisions are immutable');
end;
CREATE TRIGGER derived_research_view_revisions_no_delete
before delete on derived_research_view_revisions begin
    select raise(abort, 'derived research view revisions are immutable');
end;
CREATE TRIGGER ai_candidate_revisions_no_update before update on ai_candidate_revisions begin
    select raise(abort, 'ai candidate revisions are immutable');
end;
CREATE TRIGGER ai_candidate_revisions_no_delete before delete on ai_candidate_revisions begin
    select raise(abort, 'ai candidate revisions are immutable');
end;
CREATE TRIGGER ai_evidence_inspections_no_update before update on ai_evidence_inspections begin
    select raise(abort, 'ai evidence inspections are immutable');
end;
CREATE TRIGGER ai_overview_retry_runs_no_update before update on ai_overview_retry_runs begin
    select raise(abort, 'ai overview retry contexts are immutable');
end;
CREATE TRIGGER ai_overview_retry_runs_no_delete before delete on ai_overview_retry_runs begin
    select raise(abort, 'ai overview retry contexts are immutable');
end;
CREATE TRIGGER ai_overview_profile_runs_no_update before update on ai_overview_profile_runs begin
    select raise(abort, 'AI overview profile contexts are immutable');
end;
CREATE TRIGGER ai_attention_feedback_no_update before update on ai_attention_feedback begin
    select raise(abort, 'AI attention feedback is immutable');
end;
CREATE TRIGGER ai_attention_feedback_no_delete before delete on ai_attention_feedback begin
    select raise(abort, 'AI attention feedback is immutable');
end;
CREATE TRIGGER ai_suggestion_run_contexts_no_update before update on ai_suggestion_run_contexts begin
    select raise(abort, 'AI suggestion run contexts are immutable');
end;
CREATE TRIGGER ai_suggestion_run_contexts_no_delete before delete on ai_suggestion_run_contexts begin
    select raise(abort, 'AI suggestion run contexts are immutable');
end;
CREATE TRIGGER ai_suggestion_item_decisions_no_update before update on ai_suggestion_item_decisions begin
    select raise(abort, 'AI suggestion item decisions are immutable');
end;
CREATE TRIGGER ai_suggestion_item_decisions_no_delete before delete on ai_suggestion_item_decisions begin
    select raise(abort, 'AI suggestion item decisions are immutable');
end;
CREATE TRIGGER ai_matrix_synthesis_context_no_update
before update on ai_matrix_synthesis_run_contexts begin
    select raise(abort, 'AI matrix synthesis contexts are immutable');
end;
CREATE TRIGGER ai_matrix_synthesis_context_no_delete
before delete on ai_matrix_synthesis_run_contexts begin
    select raise(abort, 'AI matrix synthesis contexts are immutable');
end;
CREATE TRIGGER ai_matrix_synthesis_inputs_no_update
before update on ai_matrix_synthesis_input_cells begin
    select raise(abort, 'AI matrix synthesis inputs are immutable');
end;
CREATE TRIGGER ai_citation_assessments_no_update
before update on ai_citation_assessments
begin
    select raise(abort, 'ai citation assessments are immutable');
end;
CREATE TRIGGER ai_overview_confirmation_batches_no_update
before update on ai_overview_confirmation_batches
begin
    select raise(abort, 'AI overview confirmation batches are immutable');
end;
CREATE TRIGGER ai_overview_confirmation_undos_no_update
before update on ai_overview_confirmation_undos
begin
    select raise(abort, 'AI overview confirmation undos are immutable');
end;
CREATE TRIGGER ai_paper_review_confirmation_batches_no_update
before update on ai_paper_review_confirmation_batches
begin
    select raise(abort, 'AI paper review confirmation batches are immutable');
end;
CREATE TRIGGER ai_paper_review_metadata_confirmations_no_update
before update on ai_paper_review_metadata_confirmations
begin
    select raise(abort, 'AI paper review metadata confirmations are immutable');
end;
CREATE TRIGGER ai_paper_review_overview_batch_links_no_update
before update on ai_paper_review_overview_batch_links
begin
    select raise(abort, 'AI paper review overview links are immutable');
end;
CREATE TRIGGER ai_paper_review_metadata_confirmation_undos_no_update
before update on ai_paper_review_metadata_confirmation_undos
begin
    select raise(abort, 'AI paper review metadata undos are immutable');
end;
CREATE TRIGGER ai_paper_review_confirmation_undos_no_update
before update on ai_paper_review_confirmation_undos
begin
    select raise(abort, 'AI paper review undos are immutable');
end;
CREATE TRIGGER semantic_representations_no_update
before update on semantic_representations begin
    select raise(abort, 'semantic representations are immutable');
end;
CREATE TRIGGER semantic_representations_no_delete
before delete on semantic_representations begin
    select raise(abort, 'semantic representations are immutable');
end;
CREATE TRIGGER content_object_gc_paper_context_item_insert
after insert on paper_context_items
when new.image_content_sha256 is not null
begin
    delete from content_object_gc_candidates
    where content_sha256 = new.image_content_sha256;
end;
CREATE TRIGGER paper_concept_assertion_revisions_no_update
before update on paper_concept_assertion_revisions begin
    select raise(abort, 'paper concept assertion revisions are immutable');
end;
CREATE TRIGGER paper_ai_reading_session_bootstrap_no_update
before update of bootstrap_kind, source_workflow_id, source_workflow_revision,
    bootstrap_messages_json, bootstrap_hash on paper_ai_reading_sessions
when old.bootstrap_kind != new.bootstrap_kind
    or old.source_workflow_id is not new.source_workflow_id
    or old.source_workflow_revision is not new.source_workflow_revision
    or old.bootstrap_messages_json != new.bootstrap_messages_json
    or old.bootstrap_hash is not new.bootstrap_hash
begin
    select raise(abort, 'paper reading bootstrap is immutable');
end;
CREATE TRIGGER concept_search_term_link_insert
after insert on concept_terms begin
    delete from concept_search where concept_id = new.concept_id;
    insert into concept_search(concept_id, terms, label, explanation, qualifiers)
    select c.id, coalesce(group_concat(t.text, ' '), ''), c.label, c.explanation,
           trim(c.disambiguation || ' ' || c.domain || ' ' || c.tradition || ' ' || c.period)
    from concepts c
    left join concept_terms ct on ct.concept_id = c.id
    left join terms t on t.id = ct.term_id
    where c.id = new.concept_id
    group by c.id;
end;
CREATE TRIGGER concept_search_term_link_delete
after delete on concept_terms begin
    delete from concept_search where concept_id = old.concept_id;
    insert into concept_search(concept_id, terms, label, explanation, qualifiers)
    select c.id, coalesce(group_concat(t.text, ' '), ''), c.label, c.explanation,
           trim(c.disambiguation || ' ' || c.domain || ' ' || c.tradition || ' ' || c.period)
    from concepts c
    left join concept_terms ct on ct.concept_id = c.id
    left join terms t on t.id = ct.term_id
    where c.id = old.concept_id
    group by c.id;
end;
CREATE TRIGGER concept_search_term_update
after update of text on terms begin
    delete from concept_search
    where concept_id in (select concept_id from concept_terms where term_id = new.id);
    insert into concept_search(concept_id, terms, label, explanation, qualifiers)
    select c.id, coalesce(group_concat(t.text, ' '), ''), c.label, c.explanation,
           trim(c.disambiguation || ' ' || c.domain || ' ' || c.tradition || ' ' || c.period)
    from concepts c
    join concept_terms changed on changed.concept_id = c.id and changed.term_id = new.id
    left join concept_terms ct on ct.concept_id = c.id
    left join terms t on t.id = ct.term_id
    group by c.id;
end;
CREATE TRIGGER collection_item_deleted before delete on bibliographic_items
begin
    update collection_state set revision = revision + 1 where id = 1;
end;
CREATE TRIGGER collection_assignment_requires_memberships before insert on item_relation_assignments
begin
    select case when not exists (
        select 1 from collection_relations r
        join collection_memberships a on a.collection_id = r.source_id and a.item_id = new.item_id
        join collection_memberships b on b.collection_id = r.target_id and b.item_id = new.item_id
        where r.id = new.relation_id
    ) then raise(abort, 'collection endpoints require membership') end;
end;
CREATE TRIGGER collection_membership_removes_assignments before delete on collection_memberships
begin
    delete from item_relation_assignments
    where item_id = old.item_id and relation_id in (
        select id from collection_relations where source_id = old.collection_id or target_id = old.collection_id
    );
end;
CREATE TRIGGER agent_execution_workspace_terminal
after insert on "agent_journal_records"
when json_extract(new.payload_json, '$.payload.type') = 'turnFinished'
begin
    update agent_execution_workspaces set state = 'revoked'
    where conversation_id = new.conversation_id
      and turn_id = json_extract(new.payload_json, '$.payload.turnId');
end;
CREATE TRIGGER agent_change_set_files_immutable
before update on agent_change_set_files
begin
    select raise(abort, 'immutable change set file');
end;
CREATE TRIGGER content_object_gc_agent_change_insert
after insert on agent_change_set_files
begin
    delete from content_object_gc_candidates
    where content_sha256 in (new.before_sha256, new.after_sha256);
end;
CREATE TRIGGER content_object_gc_agent_change_delete
after delete on agent_change_set_files
begin
    insert into content_object_gc_candidates
        (content_sha256, unreferenced_since, not_before, reason)
    select c.sha256, strftime('%Y-%m-%dT%H:%M:%fZ','now'),
        strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days'), 'live_reference_removed'
    from content_objects c
    where c.sha256 in (old.before_sha256, old.after_sha256)
      and not exists(select 1 from content_object_references r where r.content_sha256=c.sha256)
    on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER agent_proposal_applications_identity_immutable
before update of id, change_set_id, direction, created_at on agent_proposal_applications
begin select raise(abort,'immutable proposal application'); end;
CREATE TRIGGER agent_proposal_application_files_prepared_insert
before insert on agent_proposal_application_files
when not exists(select 1 from agent_proposal_applications
    where id=new.application_id and status='prepared')
begin select raise(abort,'application plan is sealed'); end;
CREATE TRIGGER agent_proposal_applications_transition
before update of status on agent_proposal_applications
when new.status != old.status and not (
    (old.status='prepared' and new.status in ('applying','recovery_required','rolled_back')) or
    (old.status='applying' and new.status in ('applied','recovery_required','rolled_back')) or
    (old.status='recovery_required' and new.status in ('applying','applied','rolled_back')))
begin select raise(abort,'invalid application transition'); end;
CREATE TRIGGER agent_proposal_applications_complete_plan
before update of status on agent_proposal_applications
when new.status in ('applying','applied') and (
    (select count(*) from agent_proposal_application_files where application_id=new.id)=0 or
    (select count(*) from agent_proposal_application_files where application_id=new.id) !=
    (select count(*) from agent_change_set_files where change_set_id=new.change_set_id))
begin select raise(abort,'incomplete application plan'); end;
CREATE TRIGGER agent_proposal_applications_terminal_files
before update of status on agent_proposal_applications
when (new.status='applied' and exists(select 1 from agent_proposal_application_files
    where application_id=new.id and phase!='acknowledged')) or
    (new.status='rolled_back' and exists(select 1 from agent_proposal_application_files
    where application_id=new.id and phase not in ('pending','restored')))
begin select raise(abort,'unresolved application files'); end;
CREATE TRIGGER agent_proposal_application_files_transition
before update of phase on agent_proposal_application_files
when new.phase != old.phase and not (
    (old.phase='pending' and new.phase in ('dispatched','conflict','restored')) or
    (old.phase='dispatched' and new.phase in ('acknowledged','conflict','restored')) or
    (old.phase='acknowledged' and new.phase in ('conflict','restored')) or
    (old.phase='conflict' and new.phase in ('dispatched','acknowledged','restored')))
begin select raise(abort,'invalid application file transition'); end;
CREATE TRIGGER agent_proposal_applications_initial_state
before insert on agent_proposal_applications when new.status!='prepared'
begin select raise(abort,'application must start prepared'); end;
CREATE TRIGGER agent_proposal_application_files_initial_state
before insert on agent_proposal_application_files
when new.phase!='pending' or new.result_editor_revision is not null
begin select raise(abort,'application target must start pending'); end;
CREATE TRIGGER agent_proposal_application_files_execution_owner
before update of phase, result_editor_revision on agent_proposal_application_files
when not exists(select 1 from agent_proposal_applications where id=old.application_id
    and status in ('applying','recovery_required'))
begin select raise(abort,'application is not executing or reconciling'); end;
CREATE TRIGGER agent_editor_restorations_identity
before update of application_id, relative_path, restore_id, editor_session, expected_revision, created_at
on agent_editor_restorations
begin select raise(abort,'immutable editor restoration'); end;
CREATE TRIGGER agent_editor_restorations_receipt
before update of result_revision on agent_editor_restorations
when old.result_revision is not null or new.result_revision is null or not exists(
    select 1 from agent_proposal_applications where id=old.application_id and status='recovery_required'
)
begin select raise(abort,'invalid editor restoration receipt'); end;
CREATE TRIGGER agent_proposal_undos_admission
before insert on agent_proposal_undos when not exists (
    select 1 from agent_proposal_applications u
    join agent_proposal_applications a on a.id=new.original_operation_id
    join agent_change_sets c on c.id=a.change_set_id
    where u.id=new.operation_id and u.direction='undo' and u.status='prepared'
      and a.direction='apply' and a.status='applied' and c.status='applied'
      and u.change_set_id=a.change_set_id
      and not exists(select 1 from agent_proposal_application_files f
          where f.application_id=a.id and f.phase!='acknowledged')
)
begin select raise(abort,'invalid undo origin'); end;
CREATE TRIGGER agent_proposal_undos_immutable before update on agent_proposal_undos
begin select raise(abort,'immutable undo origin'); end;
CREATE TRIGGER agent_proposal_undo_sources_immutable before update on agent_proposal_undo_sources
begin select raise(abort,'immutable undo source'); end;
CREATE TRIGGER agent_proposal_undo_sources_admission
before insert on agent_proposal_undo_sources when not exists (
    select 1 from agent_proposal_applications where id=new.operation_id and status='prepared' and direction='undo'
)
begin select raise(abort,'undo plan is sealed'); end;
CREATE TRIGGER agent_proposal_undos_complete_plan
before update of status on agent_proposal_applications
when new.direction='undo' and new.status in ('applying','applied') and (
    not exists(select 1 from agent_proposal_undos where operation_id=new.id) or
    (select count(*) from agent_proposal_undo_sources where operation_id=new.id) !=
    (select count(*) from agent_proposal_application_files where application_id=new.id)
)
begin select raise(abort,'incomplete undo baseline'); end;
CREATE TRIGGER agent_conversation_no_resurrection
before insert on agent_conversations
when exists(select 1 from agent_conversation_deletions where conversation_id=new.id)
begin select raise(abort,'conversation was permanently deleted'); end;
CREATE TRIGGER agent_conversation_deletion_immutable_update
before update on agent_conversation_deletions
begin select raise(abort,'immutable conversation deletion receipt'); end;
CREATE TRIGGER agent_conversation_deletion_immutable_delete
before delete on agent_conversation_deletions
begin select raise(abort,'immutable conversation deletion receipt'); end;
CREATE TRIGGER agent_note_rejection_immutable
before update on agent_note_rejections
begin
    select raise(abort, 'immutable note rejection');
end;
CREATE TRIGGER agent_note_application_immutable before update on agent_note_applications
begin select raise(abort,'immutable note application'); end;
CREATE TRIGGER agent_note_application_not_rejected before insert on agent_note_applications
when exists(select 1 from agent_note_rejections where conversation_id=new.conversation_id and item_id=new.item_id)
begin select raise(abort,'note proposal already rejected'); end;
CREATE TRIGGER agent_note_rejection_not_applied before insert on agent_note_rejections
when exists(select 1 from agent_note_applications where conversation_id=new.conversation_id and item_id=new.item_id)
begin select raise(abort,'note proposal already applied'); end;
CREATE TRIGGER agent_note_undo_immutable before update on agent_note_undos
begin select raise(abort,'immutable note undo'); end;
CREATE TRIGGER agent_note_undo_matches_application before insert on agent_note_undos
when not exists(select 1 from agent_note_applications a where a.application_id=new.application_id
    and a.applied_revision=new.before_revision and a.after_hash=new.before_hash
    and a.before_hash=new.restored_hash)
begin select raise(abort,'note undo baseline mismatch'); end;
CREATE TRIGGER agent_proposal_applications_active_delete
before delete on agent_proposal_applications
when old.status in ('prepared','applying','recovery_required')
  and not exists(select 1 from agent_force_delete_markers m
    join agent_change_sets c on c.conversation_id=m.conversation_id
    where c.id=old.change_set_id)
begin
    select raise(abort,'unresolved proposal application');
end;
CREATE TRIGGER agent_proposal_application_files_active_delete
before delete on agent_proposal_application_files
when exists(select 1 from agent_proposal_applications where id=old.application_id
    and status in ('prepared','applying','recovery_required'))
  and not exists(select 1 from agent_force_delete_markers m
    join agent_change_sets c on c.conversation_id=m.conversation_id
    join agent_proposal_applications a on a.change_set_id=c.id
    where a.id=old.application_id)
begin
    select raise(abort,'unresolved application target');
end;
CREATE TRIGGER agent_proposal_undos_active_delete
before delete on agent_proposal_undos
when exists(select 1 from agent_proposal_applications where id=old.operation_id
    and status in ('prepared','applying','recovery_required'))
  and not exists(select 1 from agent_force_delete_markers m
    join agent_change_sets c on c.conversation_id=m.conversation_id
    join agent_proposal_applications a on a.change_set_id=c.id
    where a.id=old.operation_id)
begin
    select raise(abort,'unresolved undo origin');
end;
CREATE TRIGGER agent_proposal_undo_sources_active_delete
before delete on agent_proposal_undo_sources
when exists(select 1 from agent_proposal_applications where id=old.operation_id
    and status in ('prepared','applying','recovery_required'))
  and not exists(select 1 from agent_force_delete_markers m
    join agent_change_sets c on c.conversation_id=m.conversation_id
    join agent_proposal_applications a on a.change_set_id=c.id
    where a.id=old.operation_id)
begin
    select raise(abort,'unresolved undo source');
end;
CREATE TRIGGER agent_proposal_application_files_identity_immutable
before update of application_id, change_set_id, relative_path
    on agent_proposal_application_files
begin select raise(abort,'immutable application target identity'); end;
CREATE TRIGGER agent_proposal_application_files_target_rebind
before update of target_kind, expected_editor_session, expected_editor_revision
    on agent_proposal_application_files
when (new.target_kind is not old.target_kind or
    new.expected_editor_session is not old.expected_editor_session or
    new.expected_editor_revision is not old.expected_editor_revision) and (
    new.target_kind!='editor' or old.phase!='pending' or new.phase!='pending' or
    old.result_editor_revision is not null or new.result_editor_revision is not null or
    not exists(select 1 from agent_proposal_applications a
        where a.id=old.application_id and (
            (a.direction='apply' and a.status='recovery_required'
                and not exists(select 1 from agent_proposal_application_files f
                    where f.application_id=a.id and f.phase!='pending')) or
            (a.direction='undo' and a.status in ('prepared','recovery_required')
                and old.target_kind='editor'
                and new.expected_editor_session is not old.expected_editor_session
                and not exists(select 1 from agent_proposal_application_files f
                    where f.application_id=a.id and f.phase not in ('pending','acknowledged'))
                and exists(select 1 from agent_proposal_undos u
                    join agent_proposal_applications original on original.id=u.original_operation_id
                    where u.operation_id=a.id and original.direction='apply'
                        and original.status='applied' and original.change_set_id=a.change_set_id)))) or
    not exists(select 1 from agent_change_set_files c
        where c.change_set_id=old.change_set_id and c.relative_path=old.relative_path
        and c.before_sha256 is not null and c.after_sha256 is not null
        and c.before_executable=c.after_executable) or
    exists(select 1 from agent_editor_restorations r where r.application_id=old.application_id))
begin select raise(abort,'application target cannot be rebound'); end;
CREATE TRIGGER agent_change_sets_submission_delete
before delete on agent_submissions
begin
    delete from agent_change_sets
    where conversation_id=old.conversation_id and request_id=old.request_id
      and not exists(select 1 from agent_proposal_applications a
          where a.change_set_id=agent_change_sets.id);
end;
CREATE TRIGGER agent_proposal_applications_deleted_origin
before insert on agent_proposal_applications
when new.direction='apply' and not exists(select 1 from agent_change_sets c
    join agent_submissions s on s.conversation_id=c.conversation_id and s.request_id=c.request_id
    where c.id=new.change_set_id and s.turn_id=c.turn_id and s.context_snapshot_id=c.context_snapshot_id)
begin select raise(abort, 'deleted application origin'); end;
CREATE TRIGGER agent_file_operations_preserved_on_chat_delete
before delete on agent_proposal_applications
when exists(select 1 from agent_change_sets c
    join agent_force_delete_markers m on m.conversation_id=c.conversation_id
    where c.id=old.change_set_id)
begin select raise(abort, 'file operation belongs to manuscript'); end;
CREATE TRIGGER agent_file_targets_preserved_on_chat_delete
before delete on agent_proposal_application_files
when exists(select 1 from agent_change_sets c
    join agent_force_delete_markers m on m.conversation_id=c.conversation_id
    where c.id=old.change_set_id)
begin select raise(abort, 'file target belongs to manuscript'); end;
CREATE TRIGGER agent_file_restorations_preserved_on_chat_delete
before delete on agent_editor_restorations
when exists(select 1 from agent_proposal_applications a
    join agent_change_sets c on c.id=a.change_set_id
    join agent_force_delete_markers m on m.conversation_id=c.conversation_id
    where a.id=old.application_id)
begin select raise(abort, 'file restoration belongs to manuscript'); end;
CREATE TRIGGER agent_file_undos_preserved_on_chat_delete
before delete on agent_proposal_undos
when exists(select 1 from agent_proposal_applications a
    join agent_change_sets c on c.id=a.change_set_id
    join agent_force_delete_markers m on m.conversation_id=c.conversation_id
    where a.id=old.operation_id)
begin select raise(abort, 'file undo belongs to manuscript'); end;
CREATE TRIGGER agent_file_undo_sources_preserved_on_chat_delete
before delete on agent_proposal_undo_sources
when exists(select 1 from agent_proposal_applications a
    join agent_change_sets c on c.id=a.change_set_id
    join agent_force_delete_markers m on m.conversation_id=c.conversation_id
    where a.id=old.operation_id)
begin select raise(abort, 'file undo source belongs to manuscript'); end;
CREATE TRIGGER agent_context_policies_no_update
before update on agent_context_policies
begin
    select raise(abort, 'frozen context policy cannot change');
end;
CREATE TRIGGER agent_compaction_hook_audit_completion
before insert on agent_compaction_hook_audit
when new.notification='completed'
begin
    select case when not exists (
        select 1 from agent_compaction_hook_audit s
        where s.conversation_id=new.conversation_id and s.operation_id=new.operation_id
          and s.turn_id=new.turn_id and s.stage=new.stage and s.notification='started'
          and s.phase=new.phase and s.model_json=new.model_json
    ) then raise(abort,'hook completion lacks matching start') end;
end;
CREATE TRIGGER agent_compaction_hook_audit_no_update
before update on agent_compaction_hook_audit
begin select raise(abort,'hook audit is immutable'); end;
CREATE TRIGGER agent_initial_context_windows_immutable
before update on agent_initial_context_windows
begin
    select raise(abort, 'initial context windows are immutable');
end;
CREATE TRIGGER agent_initial_window_metadata_immutable
before update on agent_initial_window_metadata
begin
    select raise(abort, 'initial window metadata is immutable');
end;
CREATE TRIGGER agent_compact_hook_contexts_no_update
before update on agent_compact_hook_contexts
begin select raise(abort,'hook contexts are immutable'); end;
CREATE TRIGGER agent_inherited_hook_contexts_no_update
before update on agent_inherited_hook_contexts
begin select raise(abort,'inherited hook contexts are immutable'); end;
CREATE TRIGGER agent_compaction_hook_handlers_validate
before insert on agent_compaction_hook_handlers
begin
    select case when not exists (
        select 1 from agent_compaction_hook_audit a where a.seq=new.audit_seq
        and ((a.notification='started' and new.outcome is null) or
             (a.notification='completed' and new.outcome is not null))
    ) then raise(abort,'handler status differs from aggregate phase') end;
    select case when new.outcome is not null and not exists (
        select 1 from agent_compaction_hook_audit a
        join agent_compaction_hook_audit s
          on s.conversation_id=a.conversation_id and s.operation_id=a.operation_id
          and s.turn_id=a.turn_id and s.stage=a.stage and s.phase=a.phase
          and s.model_json=a.model_json and s.notification='started'
        join agent_compaction_hook_handlers h on h.audit_seq=s.seq
        where a.seq=new.audit_seq and h.handler_id=new.handler_id
          and h.display_order=new.display_order
    ) then raise(abort,'handler completion lacks matching start') end;
end;
CREATE TRIGGER agent_compaction_hook_handlers_no_update
before update on agent_compaction_hook_handlers
begin select raise(abort,'handler audit is immutable'); end;
CREATE TRIGGER agent_context_fragments_immutable
before update on agent_context_fragments
begin
    select raise(abort, 'context fragments are immutable');
end;
CREATE TRIGGER content_object_gc_reading_source_insert after insert on reading_note_sources
begin
 delete from content_object_gc_candidates where content_sha256=new.content_sha256;
end;
CREATE TRIGGER content_object_gc_reading_source_delete after delete on reading_note_sources
when exists(select 1 from content_objects where sha256=old.content_sha256)
 and not exists(select 1 from content_object_references where content_sha256=old.content_sha256)
begin
 insert into content_object_gc_candidates(content_sha256,unreferenced_since,not_before,reason)
 values(old.content_sha256,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days'),'live_reference_removed')
 on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER agent_context_checkpoints_immutable
before update on agent_context_checkpoints
begin
    select raise(abort, 'context checkpoints are immutable');
end;
CREATE TRIGGER agent_hook_spill_artifacts_no_update before update on agent_hook_spill_artifacts
begin select raise(abort,'hook spill artifacts are immutable'); end;
CREATE TRIGGER agent_hook_spill_previews_no_update before update on agent_hook_spill_previews
begin select raise(abort,'hook spill previews are immutable'); end;
CREATE TRIGGER agent_hook_spill_grants_source before insert on agent_hook_spill_grants
begin
 select case when not exists (
  select 1 from agent_compact_hook_contexts c where c.conversation_id=new.conversation_id
   and c.window_id=new.window_id and c.audit_seq=new.source_audit_seq
   and c.turn_id=new.turn_id and c.boundary_seq=new.boundary_seq
  union all
  select 1 from agent_inherited_hook_contexts c where c.conversation_id=new.conversation_id
   and c.window_id=new.window_id and c.source_audit_seq=new.source_audit_seq
   and c.turn_id=new.turn_id and c.boundary_seq=new.boundary_seq
 ) then raise(abort,'spill grant lacks completed hook context') end;
end;
CREATE TRIGGER agent_hook_spill_grants_no_update before update on agent_hook_spill_grants
begin select raise(abort,'hook spill grants are immutable'); end;
CREATE TRIGGER content_object_gc_hook_spill_insert after insert on agent_hook_spill_artifacts
begin delete from content_object_gc_candidates where content_sha256=new.content_sha256; end;
CREATE TRIGGER content_object_gc_hook_spill_delete after delete on agent_hook_spill_artifacts
when exists(select 1 from content_objects where sha256=old.content_sha256)
 and not exists(select 1 from content_object_references where content_sha256=old.content_sha256)
begin
 insert into content_object_gc_candidates(content_sha256,unreferenced_since,not_before,reason)
 values(old.content_sha256,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days'),'live_reference_removed')
 on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER agent_hook_spill_origin_delete after delete on agent_conversations
begin
 delete from agent_hook_spill_artifacts where source_conversation_id=old.id
  and not exists(select 1 from agent_hook_spill_grants g where g.artifact_id=agent_hook_spill_artifacts.id);
end;
CREATE TRIGGER agent_hook_spill_grant_delete after delete on agent_hook_spill_grants
begin
 delete from agent_hook_spill_artifacts where id=old.artifact_id
  and not exists(select 1 from agent_conversations c where c.id=source_conversation_id)
  and not exists(select 1 from agent_hook_spill_grants g where g.artifact_id=old.artifact_id);
end;
CREATE TRIGGER ai_review_decisions_no_update before update on ai_review_decisions begin
    select raise(abort, 'ai review decisions are immutable');
end;
CREATE TRIGGER ai_review_decisions_no_delete before delete on ai_review_decisions begin
    select raise(abort, 'ai review decisions are immutable');
end;
CREATE TRIGGER ai_review_decisions_target_exists before insert on ai_review_decisions begin
    select case
        when new.target_object_kind = 'reading_unit' and not exists(
            select 1 from structured_reading_units
            where id = new.target_object_id and revision = new.target_object_revision
        ) then raise(abort, 'AI review target reading unit does not exist')
        when new.target_object_kind = 'reference_record' and not exists(
            select 1 from reference_record_revisions
            where reference_record_id = new.target_object_id and revision = new.target_object_revision
        ) then raise(abort, 'AI review target reference record does not exist')
        when new.target_object_kind = 'derived_research_view' and not exists(
            select 1 from derived_research_view_revisions
            where view_id = new.target_object_id and revision = new.target_object_revision
        ) then raise(abort, 'AI review target derived view does not exist')
        when new.target_object_kind = 'paper_portrait' and (
            new.target_object_id != new.candidate_id or new.target_object_revision != new.candidate_revision
            or not exists(select 1 from ai_candidates c join ai_candidate_revisions r on r.candidate_id=c.id
                where c.id = new.target_object_id and c.candidate_kind = 'paper_portrait_v1'
                  and r.revision = new.target_object_revision)
        ) then raise(abort, 'AI review target portrait revision does not exist')
    end;
end;
CREATE TRIGGER ai_overview_template_runs_no_update before update on ai_overview_template_runs begin
    select raise(abort, 'overview template snapshots are immutable');
end;
CREATE TRIGGER reading_unit_template_fields_no_update before update on reading_unit_template_fields begin
    select raise(abort, 'reading template field identity is immutable');
end;
CREATE TRIGGER reading_unit_template_fields_no_delete before delete on reading_unit_template_fields begin
    select raise(abort, 'reading template field identity is immutable');
end;
CREATE TRIGGER ai_overview_field_confirmations_no_update
before update on ai_overview_field_confirmations
begin
    select raise(abort, 'AI overview field confirmations are immutable');
end;
CREATE TRIGGER ai_overview_template_field_guard before insert on ai_overview_field_confirmations
when not exists (
    select 1 from ai_candidate_revisions r, json_each(r.payload_json, '$.fields') f
    where r.candidate_id = new.candidate_id and r.revision = new.candidate_revision
      and json_extract(r.payload_json, '$.kind') = 'paper_overview_unit_v1'
      and json_extract(f.value, '$.field') = new.field_kind
)
begin select raise(abort, 'confirmation field outside candidate'); end;
CREATE TRIGGER ai_overview_field_review_resets_no_update
before update on ai_overview_field_review_resets begin
    select raise(abort, 'reading field review resets are immutable');
end;
CREATE TRIGGER agent_evidence_pin_clears_gc after insert on agent_evidence_images
begin delete from content_object_gc_candidates where content_sha256=new.content_sha256; end;
CREATE TRIGGER agent_note_patch_pin_clears_gc after insert on agent_note_patch_assets
begin delete from content_object_gc_candidates where content_sha256=new.content_sha256; end;
CREATE TRIGGER agent_text_patch_conversation_cleanup after delete on agent_conversations
begin
 delete from agent_note_patch_candidates where conversation_id=old.id;
 delete from agent_note_patch_decisions where conversation_id=old.id;
 delete from agent_text_patch_calls where conversation_id=old.id;
 delete from agent_text_reads where conversation_id=old.id;
 delete from agent_text_read_scopes where conversation_id=old.id;
end;
CREATE TRIGGER nal_paper_deleted before delete on bibliographic_items begin
    delete from nal_statements where exists (
        select 1 from json_tree(subject) j where j.key = 'id' and j.value = old.id
        and json_extract(subject, substr(j.fullkey,1,length(j.fullkey)-3) || '.kind') = 'paper'
    ) or exists (
        select 1 from json_tree(predicate) j where j.key = 'id' and j.value = old.id
        and json_extract(predicate, substr(j.fullkey,1,length(j.fullkey)-3) || '.kind') = 'paper'
    );
    update nal_state set revision = revision + 1 where id = 1;
end;
CREATE TRIGGER nal_note_deleted after delete on note_pages begin
    update nal_state set revision = revision + 1 where id = 1;
end;
CREATE TRIGGER concept_search_concept_insert
after insert on concepts begin
    insert into concept_search(concept_id, terms, label, explanation, qualifiers)
    values (new.id, '', new.label, new.explanation,
            trim(new.disambiguation || ' ' || new.domain || ' ' || new.tradition || ' ' || new.period));
end;
CREATE TRIGGER concept_search_concept_update
after update of label, explanation, disambiguation, domain, tradition, period on concepts begin
    delete from concept_search where concept_id = new.id;
    insert into concept_search(concept_id, terms, label, explanation, qualifiers)
    select c.id, coalesce(group_concat(t.text, ' '), ''), c.label, c.explanation,
           trim(c.disambiguation || ' ' || c.domain || ' ' || c.tradition || ' ' || c.period)
    from concepts c
    left join concept_terms ct on ct.concept_id = c.id
    left join terms t on t.id = ct.term_id
    where c.id = new.id
    group by c.id;
end;
CREATE TRIGGER concept_search_concept_delete
after delete on concepts begin
    delete from concept_search where concept_id = old.id;
end;
CREATE TRIGGER collection_concept_deleted before delete on concepts
begin
    update collection_state set revision = revision + 1 where id = 1;
end;
CREATE TRIGGER nal_concept_created after insert on concepts begin
    update nal_state set revision = revision + 1 where id = 1;
end;
CREATE TRIGGER nal_concept_updated after update on concepts begin
    update nal_state set revision = revision + 1 where id = 1;
end;
CREATE TRIGGER nal_concept_deleted before delete on concepts begin
    delete from nal_statements where exists (
        select 1 from json_tree(subject) j where j.key = 'id' and j.value = old.id
        and json_extract(subject, substr(j.fullkey,1,length(j.fullkey)-3) || '.kind') = 'concept'
    ) or exists (
        select 1 from json_tree(predicate) j where j.key = 'id' and j.value = old.id
        and json_extract(predicate, substr(j.fullkey,1,length(j.fullkey)-3) || '.kind') = 'concept'
    );
    update nal_state set revision = revision + 1 where id = 1;
end;
CREATE TRIGGER concepts_unique_name_insert before insert on concepts
when new.deleted_at is null and exists (select 1 from concepts where deleted_at is null and trim(label)=trim(new.label))
begin
    select raise(abort, '概念名称已存在，请使用不同名称，或用 ` 添加语境');
end;
CREATE TRIGGER concepts_unique_name_update before update of label,deleted_at on concepts
when new.deleted_at is null and (trim(new.label)<>trim(old.label) or old.deleted_at is not null)
 and exists (select 1 from concepts where id<>old.id and deleted_at is null and trim(label)=trim(new.label))
begin
    select raise(abort, '概念名称已存在，请使用不同名称，或用 ` 添加语境');
end;
CREATE TRIGGER nal_concept_soft_deleted after update of deleted_at on concepts
when old.deleted_at is null and new.deleted_at is not null
begin
    delete from nal_annotations where concept_id=new.id;
    delete from nal_relation_rules where relation_concept_id=new.id;
    delete from nal_statements where exists (
        select 1 from json_tree(subject) j where j.key='id' and j.value=new.id
        and json_extract(subject, substr(j.fullkey,1,length(j.fullkey)-3)||'.kind')='concept'
    ) or exists (
        select 1 from json_tree(predicate) j where j.key='id' and j.value=new.id
        and json_extract(predicate, substr(j.fullkey,1,length(j.fullkey)-3)||'.kind')='concept'
    );
end;
CREATE TRIGGER bibliographic_structured_resources_created after insert on bibliographic_items begin
    insert into structured_resources(id,kind,paper_id,title) values(lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(6))),'portrait',new.id,'文献画像');
    insert into structured_resources(id,kind,paper_id,title) values(lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(6))),'structuredReading',new.id,'结构化阅读');
end;
CREATE TRIGGER bibliographic_paper_template_created after insert on bibliographic_items begin
    insert into structured_resources(id,kind,title) values(lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(2)))||'-'||lower(hex(randomblob(6))),'readingTemplate','本文阅读模板');
    insert into structured_paper_template_owners(template_id,paper_id) select id,new.id from structured_resources where rowid=last_insert_rowid();
end;
CREATE TRIGGER bibliographic_structured_resources_deleted before delete on bibliographic_items begin
    delete from ai_resource_template_runs where paper_id=old.id;
    delete from structured_resources where paper_id=old.id;
    delete from structured_resources where id in (
        select template_id from structured_paper_template_owners where paper_id=old.id
    );
end;
CREATE TRIGGER hbs_note_baseline_asset_pin after insert on hbs_note_baseline_assets
begin delete from content_object_gc_candidates where content_sha256=new.content_sha256; end;
CREATE TRIGGER reading_note_origin_link_insert after insert on reading_note_sources
begin
    insert into note_links
        (id, source_page_id, source_block_id, target_kind, target_id,
         relation_type, target_snapshot_json, created_at)
    select 'reading-origin:' || new.block_id, new.page_id, null, 'paper', new.paper_id_snapshot,
           'derived_from', json_object('labelSnapshot', new.paper_title_snapshot,
                                       'quoteSnapshot', new.quote_exact), new.created_at
    where not exists (
        select 1 from note_links l where l.source_page_id = new.page_id
        and l.source_block_id is null and l.target_kind = 'paper'
        and l.target_id = new.paper_id_snapshot and l.relation_type = 'derived_from'
    );
end;
CREATE TRIGGER note_favorite_added after update of is_favorite on note_pages
when new.is_favorite = 1 and old.is_favorite = 0
begin
    update note_favorite_order set position = position + 1;
    insert into note_favorite_order(page_id, position) values(new.id, 0);
end;
CREATE TRIGGER note_favorite_removed after update of is_favorite on note_pages
when new.is_favorite = 0
begin
    delete from note_favorite_order where page_id = new.id;
end;
CREATE TRIGGER note_favorite_created after insert on note_pages
when new.is_favorite = 1
begin
    update note_favorite_order set position = position + 1;
    insert into note_favorite_order(page_id, position) values(new.id, 0);
end;
CREATE TRIGGER hbs_preservation_asset_pin after insert on hbs_preservation_assets
begin delete from content_object_gc_candidates where content_sha256=new.content_sha256; end;
CREATE TRIGGER note_conflict_resolution_requires_page_insert
before insert on note_conflict_resolutions when new.page_id is null
begin select raise(abort,'conflict receipt requires a live page'); end;
CREATE TRIGGER note_conflict_resolution_requires_page_update
before update of page_id on note_conflict_resolutions when new.page_id is null
begin select raise(abort,'conflict receipt requires a live page'); end;
CREATE TRIGGER note_page_catalog_generation_insert after insert on note_page_catalog
begin update note_page_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_page_catalog_generation_update after update on note_page_catalog
begin update note_page_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_page_catalog_generation_delete after delete on note_page_catalog
begin update note_page_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_catalog_projection_error_insert after insert on note_blocks begin
 insert into note_catalog_projection_errors select * from note_catalog_projection_error_values where block_id=new.id; end;
CREATE TRIGGER note_catalog_projection_error_update after update of page_id,block_type,content_json,props_json,scope_kind,status on note_blocks
 when old.page_id is not new.page_id or old.block_type is not new.block_type or old.content_json is not new.content_json
 or old.props_json is not new.props_json or old.scope_kind is not new.scope_kind or old.status is not new.status
begin
 delete from note_catalog_projection_errors where block_id=old.id;
 insert into note_catalog_projection_errors select * from note_catalog_projection_error_values where block_id=new.id;
end;
CREATE TRIGGER note_catalog_projection_dirty_insert after insert on note_catalog_blocks
begin insert into note_catalog_title_dirty select new.page_id where not exists(select 1 from note_catalog_title_dirty where page_id=new.page_id); end;
CREATE TRIGGER note_catalog_projection_dirty_delete after delete on note_catalog_blocks
when exists(select 1 from note_pages where id=old.page_id)
begin insert into note_catalog_title_dirty select old.page_id where not exists(select 1 from note_catalog_title_dirty where page_id=old.page_id); end;
CREATE TRIGGER note_catalog_projection_dirty_update after update on note_catalog_blocks
begin
 insert into note_catalog_title_dirty select new.page_id where not exists(select 1 from note_catalog_title_dirty where page_id=new.page_id);
 insert into note_catalog_title_dirty select old.page_id where old.page_id<>new.page_id and not exists(select 1 from note_catalog_title_dirty where page_id=old.page_id)
  and exists(select 1 from note_pages where id=old.page_id);
end;
CREATE TRIGGER note_catalog_projection_insert after insert on note_blocks
begin
 insert into note_catalog_blocks select * from note_catalog_block_values where block_id=new.id;
end;
CREATE TRIGGER note_catalog_projection_update
 after update of page_id,parent_block_id,position,block_type,content_json,props_json,scope_kind,status on note_blocks
 when old.page_id is not new.page_id or old.parent_block_id is not new.parent_block_id
  or old.position is not new.position or old.block_type is not new.block_type
  or old.content_json is not new.content_json or old.props_json is not new.props_json or old.scope_kind is not new.scope_kind or old.status is not new.status
begin
 delete from note_catalog_blocks where block_id=old.id and not exists(select 1 from note_catalog_block_values where block_id=new.id);
 insert into note_catalog_blocks select * from note_catalog_block_values where block_id=new.id
 on conflict(block_id) do update set page_id=excluded.page_id,parent_id=excluded.parent_id,
  position=excluded.position,search_text=excluded.search_text,first_line=excluded.first_line,folded_text=excluded.folded_text
 where page_id is not excluded.page_id or parent_id is not excluded.parent_id or position is not excluded.position
  or search_text is not excluded.search_text or first_line is not excluded.first_line or folded_text is not excluded.folded_text;
end;
CREATE TRIGGER note_catalog_block_search_insert after insert on note_catalog_blocks begin
 insert into note_catalog_block_search(rowid,folded_text)values(new.rowid,new.folded_text);
 update note_catalog_search_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_catalog_block_search_delete after delete on note_catalog_blocks begin
 insert into note_catalog_block_search(note_catalog_block_search,rowid,folded_text)values('delete',old.rowid,old.folded_text);
 update note_catalog_search_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_catalog_block_search_update after update of folded_text on note_catalog_blocks
 when old.folded_text is not new.folded_text begin
 insert into note_catalog_block_search(note_catalog_block_search,rowid,folded_text)values('delete',old.rowid,old.folded_text);
 insert into note_catalog_block_search(rowid,folded_text)values(new.rowid,new.folded_text); end;
CREATE TRIGGER note_catalog_metadata_search_insert after insert on note_catalog_metadata_text begin
 insert into note_catalog_metadata_search(rowid,folded_text)values(new.rowid,new.folded_text);
 update note_catalog_search_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_catalog_metadata_search_delete after delete on note_catalog_metadata_text begin
 insert into note_catalog_metadata_search(note_catalog_metadata_search,rowid,folded_text)values('delete',old.rowid,old.folded_text);
 update note_catalog_search_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_catalog_metadata_search_update after update of folded_text on note_catalog_metadata_text
 when old.folded_text is not new.folded_text begin
 insert into note_catalog_metadata_search(note_catalog_metadata_search,rowid,folded_text)values('delete',old.rowid,old.folded_text);
 insert into note_catalog_metadata_search(rowid,folded_text)values(new.rowid,new.folded_text); end;
CREATE TRIGGER note_catalog_metadata_projection_insert after insert on note_page_catalog begin
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=new.id; end;
CREATE TRIGGER note_catalog_block_search_generation_update after update of search_text on note_catalog_blocks
 when old.search_text is not new.search_text begin
 update note_catalog_search_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_catalog_metadata_search_generation_update after update of search_text on note_catalog_metadata_text
 when old.search_text is not new.search_text begin
 update note_catalog_search_state set generation=generation+1 where id=1; end;
CREATE TRIGGER note_catalog_order_insert after insert on note_page_catalog
begin
    update note_page_catalog set
      (catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,catalog_source_key,catalog_source_down,catalog_updated_ms) = (
        with keys as materialized (
          select ra_note_sort_key_v1(new.title) as title_key,
            ra_note_sort_key_v1(case new.category when 'independent' then '独立笔记' else '附属笔记' end) as category_key,
            ra_note_sort_key_v1(new.source_label) as source_key
        ) select title_key,ra_note_reverse_key_v1(title_key),category_key,ra_note_reverse_key_v1(category_key),
          source_key,ra_note_reverse_key_v1(source_key),ra_note_utc_millis_v1(new.updated_at) from keys
      ) where id=new.id;
end;
CREATE TRIGGER note_catalog_order_text_update after update of title,category,source_label on note_page_catalog
when old.title is not new.title or old.category is not new.category or old.source_label is not new.source_label
begin
    update note_page_catalog set
      (catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,catalog_source_key,catalog_source_down) = (
        with keys as materialized (
          select ra_note_sort_key_v1(new.title) as title_key,
            ra_note_sort_key_v1(case new.category when 'independent' then '独立笔记' else '附属笔记' end) as category_key,
            ra_note_sort_key_v1(new.source_label) as source_key
        ) select title_key,ra_note_reverse_key_v1(title_key),category_key,ra_note_reverse_key_v1(category_key),
          source_key,ra_note_reverse_key_v1(source_key) from keys
      ) where id=new.id;
end;
CREATE TRIGGER note_catalog_order_time_update after update of updated_at on note_page_catalog
when old.updated_at is not new.updated_at
begin
    update note_page_catalog set catalog_updated_ms=ra_note_utc_millis_v1(new.updated_at) where id=new.id;
end;
CREATE TRIGGER note_page_catalog_note_pages_insert after insert on note_pages
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
end;
CREATE TRIGGER note_page_catalog_note_pages_update after update on note_pages
begin
 insert into note_catalog_title_cache select * from note_catalog_title_values
 where page_id=new.id and exists(select 1 from note_catalog_title_dirty where page_id=new.id)
 on conflict(page_id) do update set body_title=excluded.body_title;
 delete from note_catalog_title_dirty where page_id=new.id;
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.id and old.id<>new.id
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
end;
CREATE TRIGGER note_page_catalog_note_pages_delete after delete on note_pages
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 delete from note_page_catalog where id=old.id;
end;
CREATE TRIGGER note_page_catalog_reading_note_sources_insert after insert on reading_note_sources
begin
 insert into note_catalog_title_cache select * from note_catalog_title_values
 where page_id=new.page_id and exists(select 1 from note_catalog_title_dirty where page_id=new.page_id)
 on conflict(page_id) do update set body_title=excluded.body_title;
 delete from note_catalog_title_dirty where page_id=new.page_id;
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=new.page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_page_catalog_reading_note_sources_update after update on reading_note_sources
begin
 insert into note_catalog_title_cache select * from note_catalog_title_values
 where page_id=new.page_id and exists(select 1 from note_catalog_title_dirty where page_id=new.page_id)
 on conflict(page_id) do update set body_title=excluded.body_title;
 delete from note_catalog_title_dirty where page_id=new.page_id;
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.page_id and old.page_id<>new.page_id
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=new.page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=old.page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_page_catalog_reading_note_sources_delete after delete on reading_note_sources
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=old.page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_page_catalog_note_links_insert after insert on note_links
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.source_page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=new.source_page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_page_catalog_note_links_update after update on note_links
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.source_page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.source_page_id and old.source_page_id<>new.source_page_id
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=new.source_page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=old.source_page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_page_catalog_note_links_delete after delete on note_links
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.source_page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_catalog_metadata_text select * from note_catalog_metadata_text_values where page_id=old.source_page_id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_page_catalog_note_favorite_order_insert after insert on note_favorite_order
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
end;
CREATE TRIGGER note_page_catalog_note_favorite_order_update after update on note_favorite_order
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=new.page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.page_id and old.page_id<>new.page_id
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
end;
CREATE TRIGGER note_page_catalog_note_favorite_order_delete after delete on note_favorite_order
begin
 insert into note_page_catalog(id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,revision) select * from note_page_catalog_values where id=old.page_id and 1
 on conflict(id) do update set title=excluded.title,category=excluded.category,source_id=excluded.source_id,source_label=excluded.source_label,updated_at=excluded.updated_at,status=excluded.status,is_favorite=excluded.is_favorite,favorite_position=excluded.favorite_position,revision=excluded.revision
 where note_page_catalog.title is not excluded.title or note_page_catalog.category is not excluded.category or note_page_catalog.source_id is not excluded.source_id or note_page_catalog.source_label is not excluded.source_label or note_page_catalog.updated_at is not excluded.updated_at or note_page_catalog.status is not excluded.status or note_page_catalog.is_favorite is not excluded.is_favorite or note_page_catalog.favorite_position is not excluded.favorite_position or note_page_catalog.revision is not excluded.revision;
end;
CREATE TRIGGER note_catalog_metadata_projection_update
 after update of title,source_label,source_id on note_page_catalog
 when old.title is not new.title or old.source_label is not new.source_label or old.source_id is not new.source_id
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id=new.id
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER writing_note_catalog_search_insert after insert on writing_note_catalog begin
 insert into writing_note_catalog_metadata_search(rowid,metadata_text)values(new.rowid,new.metadata_text); end;
CREATE TRIGGER writing_note_catalog_search_delete after delete on writing_note_catalog begin
 insert into writing_note_catalog_metadata_search(writing_note_catalog_metadata_search,rowid,metadata_text)values('delete',old.rowid,old.metadata_text); end;
CREATE TRIGGER writing_note_catalog_search_update after update of metadata_text on writing_note_catalog when old.metadata_text is not new.metadata_text begin
 insert into writing_note_catalog_metadata_search(writing_note_catalog_metadata_search,rowid,metadata_text)values('delete',old.rowid,old.metadata_text);
 insert into writing_note_catalog_metadata_search(rowid,metadata_text)values(new.rowid,new.metadata_text); end;
CREATE TRIGGER writing_note_catalog_generation_insert after insert on writing_note_catalog begin
 update writing_note_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER writing_note_catalog_generation_update after update on writing_note_catalog begin
 update writing_note_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER writing_note_catalog_generation_delete after delete on writing_note_catalog begin
 update writing_note_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER writing_note_catalog_body_search_insert after insert on writing_note_catalog_body begin
 insert into writing_note_catalog_body_search(rowid,folded_text)values(new.rowid,new.folded_text); end;
CREATE TRIGGER writing_note_catalog_body_search_delete after delete on writing_note_catalog_body begin
 insert into writing_note_catalog_body_search(writing_note_catalog_body_search,rowid,folded_text)values('delete',old.rowid,old.folded_text); end;
CREATE TRIGGER writing_note_catalog_body_search_update after update of folded_text on writing_note_catalog_body when old.folded_text is not new.folded_text begin
 insert into writing_note_catalog_body_search(writing_note_catalog_body_search,rowid,folded_text)values('delete',old.rowid,old.folded_text);
 insert into writing_note_catalog_body_search(rowid,folded_text)values(new.rowid,new.folded_text); end;
CREATE TRIGGER writing_note_catalog_body_generation_insert after insert on writing_note_catalog_body begin
 update writing_note_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER writing_note_catalog_body_generation_update after update on writing_note_catalog_body begin
 update writing_note_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER writing_note_catalog_body_generation_delete after delete on writing_note_catalog_body begin
 update writing_note_catalog_state set generation=generation+1 where id=1; end;
CREATE TRIGGER writing_note_catalog_file_insert after insert on manuscript_files
 when lower(substr(new.relative_path,-7))='.ranote'
begin
 insert into writing_note_catalog(manuscript_id,relative_path,source_hash,title,source_label,status,updated_at,updated_ms,title_key,title_down,source_key,source_down,metadata_text)
 select manuscript_id,relative_path,source_hash,title,source_label,status,updated_at,updated_ms,title_key,ra_note_reverse_key_v1(title_key),source_key,ra_note_reverse_key_v1(source_key),metadata_text from writing_note_catalog_file_values where manuscript_id=new.manuscript_id and relative_path=new.relative_path;
end;
CREATE TRIGGER writing_note_catalog_file_update after update of sha256,modified_at,relative_path on manuscript_files
begin
 delete from writing_note_catalog where manuscript_id=new.manuscript_id and relative_path=new.relative_path and lower(substr(new.relative_path,-7))<>'.ranote';
 insert into writing_note_catalog(manuscript_id,relative_path,source_hash,title,source_label,status,updated_at,updated_ms,title_key,title_down,source_key,source_down,metadata_text)
 select manuscript_id,relative_path,source_hash,title,source_label,status,updated_at,updated_ms,title_key,ra_note_reverse_key_v1(title_key),source_key,ra_note_reverse_key_v1(source_key),metadata_text from writing_note_catalog_file_values where manuscript_id=new.manuscript_id and relative_path=new.relative_path and 1
 on conflict(manuscript_id,relative_path) do update set
  note_id=case when writing_note_catalog.source_hash<>excluded.source_hash then null else writing_note_catalog.note_id end,
  state=case when writing_note_catalog.source_hash<>excluded.source_hash then 'pending' else writing_note_catalog.state end,
  error_cause=case when writing_note_catalog.source_hash<>excluded.source_hash then null else writing_note_catalog.error_cause end,
  source_hash=excluded.source_hash,title=excluded.title,title_key=excluded.title_key,title_down=excluded.title_down,
  updated_at=excluded.updated_at,updated_ms=excluded.updated_ms,metadata_text=excluded.metadata_text
 where writing_note_catalog.source_hash is not excluded.source_hash or writing_note_catalog.title is not excluded.title or writing_note_catalog.updated_at is not excluded.updated_at;
 delete from writing_note_catalog_body where manuscript_id=new.manuscript_id and relative_path=new.relative_path
  and exists(select 1 from writing_note_catalog c where c.manuscript_id=new.manuscript_id and c.relative_path=new.relative_path and c.state='pending');
end;
CREATE TRIGGER writing_note_catalog_manuscript_update after update of title,status on manuscripts
 when old.title is not new.title or old.status is not new.status
begin
 update writing_note_catalog set source_label=new.title,status=new.status,
  source_key=ra_note_sort_key_v1(new.title),source_down=ra_note_reverse_key_v1(ra_note_sort_key_v1(new.title)),
  metadata_text=ra_note_fold_v1(title || ' ' || new.title) where manuscript_id=new.id;
end;
CREATE TRIGGER writing_note_catalog_counts_insert after insert on writing_note_catalog begin
 update writing_note_catalog_counts set count=count+1 where status=new.status and state=new.state;
end;
CREATE TRIGGER writing_note_catalog_counts_delete after delete on writing_note_catalog begin
 update writing_note_catalog_counts set count=count-1 where status=old.status and state=old.state;
end;
CREATE TRIGGER writing_note_catalog_counts_update after update of status,state on writing_note_catalog
 when old.status is not new.status or old.state is not new.state
begin
 update writing_note_catalog_counts set count=count-1 where status=old.status and state=old.state;
 update writing_note_catalog_counts set count=count+1 where status=new.status and state=new.state;
end;
CREATE TRIGGER note_catalog_metadata_pending_insert after insert on note_catalog_metadata_text
begin delete from note_catalog_metadata_pending where page_id=new.page_id; end;
CREATE TRIGGER note_catalog_metadata_pending_update after update of search_text on note_catalog_metadata_text
begin delete from note_catalog_metadata_pending where page_id=new.page_id; end;
CREATE TRIGGER note_catalog_metadata_note_page_tags_insert after insert on note_page_tags
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(new.page_id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_note_page_tags_update after update on note_page_tags
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(new.page_id,old.page_id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_note_page_tags_delete after delete on note_page_tags
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(old.page_id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_project_note_pages_insert after insert on project_note_pages
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(new.page_id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_project_note_pages_update after update on project_note_pages
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(new.page_id,old.page_id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_project_note_pages_delete after delete on project_note_pages
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(old.page_id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_tag_name after update of name on tags
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from note_page_tags where tag_id in(new.id,old.id))
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_project_title after update of title on research_projects
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from project_note_pages where project_id in(new.id,old.id))
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_item_creators_insert after insert on item_creators
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where paper_id_snapshot in(new.item_id))
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_item_creators_update after update on item_creators
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where paper_id_snapshot in(new.item_id,old.item_id))
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_item_creators_delete after delete on item_creators
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where paper_id_snapshot in(old.item_id))
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_creator_name after update of literal_name,family_name,given_name on creators
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select s.page_id from reading_note_sources s join item_creators x on x.item_id=s.paper_id_snapshot where x.creator_id in(new.id,old.id))
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_bibliographic_items_insert after insert on bibliographic_items
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where paper_id_snapshot=new.id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_bibliographic_items_update after update of trashed_at on bibliographic_items
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where paper_id_snapshot=new.id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_bibliographic_items_delete after delete on bibliographic_items
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where paper_id_snapshot=old.id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_attachments_insert after insert on attachments
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where attachment_id_snapshot=new.id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_attachments_update after update of content_sha256 on attachments
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where attachment_id_snapshot=new.id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER note_catalog_metadata_attachments_delete after delete on attachments
begin
 insert into note_catalog_metadata_text(page_id,search_text,folded_text)
 select page_id,search_text,folded_text from note_catalog_metadata_text_values where page_id in(select page_id from reading_note_sources where attachment_id_snapshot=old.id)
 on conflict(page_id) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text;
end;
CREATE TRIGGER agent_items_insert instead of insert on agent_items begin
    insert into agent_journal_records(conversation_id,ordinal,schema_version,payload_json)
    values(new.conversation_id,new.ordinal,new.schema_version,new.payload_json);
end;
CREATE TRIGGER agent_items_update instead of update on agent_items begin
    update agent_journal_records set conversation_id=new.conversation_id,
        ordinal=new.ordinal,schema_version=new.schema_version,payload_json=new.payload_json
    where conversation_id=old.conversation_id and ordinal=old.ordinal;
end;
CREATE TRIGGER agent_items_delete instead of delete on agent_items begin
    delete from agent_journal_records
    where conversation_id=old.conversation_id and ordinal=old.ordinal;
end;
CREATE TRIGGER agent_search_message_start after insert on agent_journal_records
begin
    insert into agent_messages(conversation_id,item_id,turn_id,role,start_ordinal,last_ordinal)
    select conversation_id,item_id,turn_id,role,ordinal,ordinal from agent_search_events
    where conversation_id=new.conversation_id and ordinal=new.ordinal
        and event_type='itemStarted'
        and role in ('userMessage','assistantMessage','reasoningSummary');
end;
CREATE TRIGGER agent_search_message_delta after insert on agent_journal_records
when json_extract(new.payload_json,'$.payload.type') in ('textDelta','reasoningSummaryDelta')
    and (select coalesce_text from data_projection_control where singleton=1)=0
begin
    update agent_messages set
        body=body || (select body from agent_search_events
            where conversation_id=new.conversation_id and ordinal=new.ordinal),
        last_ordinal=new.ordinal
    where conversation_id=new.conversation_id
        and item_id=json_extract(new.payload_json,'$.payload.itemId')
        and completed=0 and last_ordinal<new.ordinal
        and exists(select 1 from agent_search_events e where e.conversation_id=new.conversation_id
            and e.ordinal=new.ordinal and e.item_id=agent_messages.item_id
            and e.turn_id=agent_messages.turn_id and e.body is not null);
end;
CREATE TRIGGER agent_search_message_complete after insert on agent_journal_records
when json_extract(new.payload_json,'$.payload.type')='itemCompleted'
begin
    update agent_messages set completed=1,last_ordinal=new.ordinal
    where conversation_id=new.conversation_id
        and item_id=json_extract(new.payload_json,'$.payload.itemId')
        and completed=0 and last_ordinal<new.ordinal
        and exists(select 1 from agent_search_events e where e.conversation_id=new.conversation_id
            and e.ordinal=new.ordinal and e.item_id=agent_messages.item_id
            and e.turn_id=agent_messages.turn_id);
end;
CREATE TRIGGER agent_message_text_complete after insert on agent_journal_records
when json_extract(new.payload_json,'$.payload.type')='itemCompleted'
    and exists(select 1 from agent_messages m where m.conversation_id=new.conversation_id
        and m.item_id=json_extract(new.payload_json,'$.payload.itemId')
        and m.turn_id=json_extract(new.payload_json,'$.payload.turnId'))
begin
    update agent_journal_records set payload_json=ranges.compacted_json
    from (
        with spans as materialized (
            select ordinal,payload_json,coalesce(sum(coalesce(
                json_extract(payload_json,'$.payload.byteLength'),
                length(cast(json_extract(payload_json,'$.payload.text') as blob))))
                over (order by ordinal rows between unbounded preceding and 1 preceding),0) as byte_offset
            from agent_journal_records
            where conversation_id=new.conversation_id and ordinal<new.ordinal
                and json_extract(payload_json,'$.payload.itemId')=json_extract(new.payload_json,'$.payload.itemId')
                and json_extract(payload_json,'$.payload.turnId')=json_extract(new.payload_json,'$.payload.turnId')
                and json_extract(payload_json,'$.payload.type') in ('textDelta','storedTextSlice')
        )
        select ordinal,json_set(json_remove(payload_json,'$.payload.text'),
            '$.payload.type','storedTextSlice',
            '$.payload.byteLength',length(cast(json_extract(payload_json,'$.payload.text') as blob)),
            '$.payload.byteOffset',byte_offset) as compacted_json
        from spans where json_extract(payload_json,'$.payload.type')='textDelta'
            and json_type(payload_json,'$.payload.text')='text'
    ) as ranges
    where agent_journal_records.conversation_id=new.conversation_id
        and agent_journal_records.ordinal=ranges.ordinal;
end;
CREATE TRIGGER agent_reasoning_parts_insert after insert on agent_messages
when new.role='reasoningSummary' and new.completed=1
begin
    insert into agent_reasoning_parts(conversation_id,item_id,part_ordinal,
        summary_index,start_byte,len_byte)
    select new.conversation_id,new.item_id,cast(p.key as integer),
        json_extract(p.value,'$.index'),json_extract(p.value,'$.startByte'),json_extract(p.value,'$.lenByte')
    from agent_journal_records r,json_each(r.payload_json,'$.payload.kind.parts') p
    where r.conversation_id=new.conversation_id and r.ordinal=new.last_ordinal
        and json_extract(r.payload_json,'$.payload.type') in ('itemAccepted','storedItemAccepted')
        and json_extract(r.payload_json,'$.payload.kind.type')='reasoningSummary'
        and json_extract(r.payload_json,'$.payload.itemId')=new.item_id
        and json_extract(r.payload_json,'$.payload.turnId')=new.turn_id;
end;
CREATE TRIGGER agent_reasoning_parts_update after update of completed,body,last_ordinal,role on agent_messages
when new.role='reasoningSummary' or old.role='reasoningSummary'
begin
    delete from agent_reasoning_parts
    where conversation_id=old.conversation_id and item_id=old.item_id;
    insert into agent_reasoning_parts(conversation_id,item_id,part_ordinal,
        summary_index,start_byte,len_byte)
    select new.conversation_id,new.item_id,cast(p.key as integer),
        json_extract(p.value,'$.index'),json_extract(p.value,'$.startByte'),json_extract(p.value,'$.lenByte')
    from agent_journal_records r,json_each(r.payload_json,'$.payload.kind.parts') p
    where new.role='reasoningSummary' and new.completed=1
        and r.conversation_id=new.conversation_id and r.ordinal=new.last_ordinal
        and json_extract(r.payload_json,'$.payload.type') in ('itemAccepted','storedItemAccepted')
        and json_extract(r.payload_json,'$.payload.kind.type')='reasoningSummary'
        and json_extract(r.payload_json,'$.payload.itemId')=new.item_id
        and json_extract(r.payload_json,'$.payload.turnId')=new.turn_id;
end;
CREATE TRIGGER agent_message_canonical_accept after insert on agent_journal_records
when json_extract(new.payload_json,'$.payload.type')='itemAccepted'
    and json_extract(new.payload_json,'$.payload.kind.type') in ('assistantMessage','reasoningSummary')
begin
    insert into agent_messages(conversation_id,item_id,turn_id,role,
        start_ordinal,last_ordinal,completed,body)
    values(new.conversation_id,json_extract(new.payload_json,'$.payload.itemId'),
        json_extract(new.payload_json,'$.payload.turnId'),json_extract(new.payload_json,'$.payload.kind.type'),
        new.ordinal,new.ordinal,1,json_extract(new.payload_json,'$.payload.text'))
    on conflict(conversation_id,item_id) do update set
        last_ordinal=excluded.last_ordinal,completed=1,body=excluded.body
    where agent_messages.completed=0 and agent_messages.turn_id=excluded.turn_id;

    -- Assistant text retains 206's immutable prefix scan and byte proof.
    update agent_journal_records set payload_json=ranges.compacted_json
    from (
        with spans as materialized (
            select ordinal,payload_json,coalesce(sum(coalesce(
                json_extract(payload_json,'$.payload.byteLength'),
                length(cast(json_extract(payload_json,'$.payload.text') as blob))))
                over (order by ordinal rows between unbounded preceding and 1 preceding),0) as byte_offset
            from agent_journal_records
            where conversation_id=new.conversation_id and ordinal<new.ordinal
                and json_extract(new.payload_json,'$.payload.kind.type')='assistantMessage'
                and json_extract(payload_json,'$.payload.itemId')=json_extract(new.payload_json,'$.payload.itemId')
                and json_extract(payload_json,'$.payload.turnId')=json_extract(new.payload_json,'$.payload.turnId')
                and json_extract(payload_json,'$.payload.type') in ('textDelta','storedTextSlice')
        )
        select s.ordinal,json_set(json_remove(s.payload_json,'$.payload.text'),
            '$.payload.type','storedTextSlice',
            '$.payload.byteLength',length(cast(json_extract(s.payload_json,'$.payload.text') as blob)),
            '$.payload.byteOffset',s.byte_offset) as compacted_json
        from spans s join agent_messages m on m.conversation_id=new.conversation_id
            and m.item_id=json_extract(new.payload_json,'$.payload.itemId')
            and m.turn_id=json_extract(new.payload_json,'$.payload.turnId') and m.completed=1
        where json_extract(s.payload_json,'$.payload.type')='textDelta'
            and json_type(s.payload_json,'$.payload.text')='text'
            and cast(substr(cast(m.body as blob),s.byte_offset+1,
                length(cast(json_extract(s.payload_json,'$.payload.text') as blob))) as blob)
                =cast(json_extract(s.payload_json,'$.payload.text') as blob)
    ) as ranges
    where agent_journal_records.conversation_id=new.conversation_id
        and agent_journal_records.ordinal=ranges.ordinal;

    -- Summary parts can arrive interleaved and their final text may replace the
    -- draft. Offset each part independently and compact only exactly proven bytes.
    -- Freeze three small identity fields once; repeated JSON extraction would
    -- otherwise reparse the large canonical item for every delta.
    update agent_journal_records set payload_json=ranges.compacted_json
    from (
        with accepted_identity as materialized (
            select json_extract(new.payload_json,'$.payload.itemId') as item_id,
                json_extract(new.payload_json,'$.payload.turnId') as turn_id,
                json_extract(new.payload_json,'$.payload.kind.type') as kind
        ), spans as materialized (
            select ordinal,payload_json,coalesce(sum(coalesce(
                json_extract(payload_json,'$.payload.byteLength'),
                length(cast(json_extract(payload_json,'$.payload.text') as blob))))
                over (partition by json_extract(payload_json,'$.payload.summaryIndex')
                    order by ordinal rows between unbounded preceding and 1 preceding),0) as part_offset
            from agent_journal_records
            where conversation_id=new.conversation_id and ordinal<new.ordinal
                and (select kind from accepted_identity)='reasoningSummary'
                and json_extract(payload_json,'$.payload.itemId')=(select item_id from accepted_identity)
                and json_extract(payload_json,'$.payload.turnId')=(select turn_id from accepted_identity)
                and json_extract(payload_json,'$.payload.type') in ('reasoningSummaryDelta','storedReasoningSlice')
        )
        select s.ordinal,json_set(json_remove(s.payload_json,'$.payload.text'),
            '$.payload.type','storedReasoningSlice',
            '$.payload.byteLength',length(cast(json_extract(s.payload_json,'$.payload.text') as blob)),
            '$.payload.byteOffset',p.start_byte+s.part_offset) as compacted_json
        from spans s join agent_messages m on m.conversation_id=new.conversation_id
            and m.item_id=(select item_id from accepted_identity)
            and m.turn_id=(select turn_id from accepted_identity) and m.completed=1
        join agent_reasoning_parts p
            on p.conversation_id=new.conversation_id
            and p.item_id=(select item_id from accepted_identity)
            and p.summary_index=json_extract(s.payload_json,'$.payload.summaryIndex')
        where json_extract(s.payload_json,'$.payload.type')='reasoningSummaryDelta'
            and json_type(s.payload_json,'$.payload.text')='text'
            and s.part_offset+length(cast(json_extract(s.payload_json,'$.payload.text') as blob))
                <=p.len_byte
            and cast(substr(cast(m.body as blob),p.start_byte+s.part_offset+1,
                length(cast(json_extract(s.payload_json,'$.payload.text') as blob))) as blob)
                =cast(json_extract(s.payload_json,'$.payload.text') as blob)
    ) as ranges
    where agent_journal_records.conversation_id=new.conversation_id
        and agent_journal_records.ordinal=ranges.ordinal;

    update agent_journal_records set payload_json=json_set(
        json_remove(payload_json,'$.payload.text'),'$.payload.type','storedItemAccepted')
    where conversation_id=new.conversation_id and ordinal=new.ordinal
        and json_type(new.payload_json,'$.payload.text')='text'
        and exists(select 1 from agent_messages m where m.conversation_id=new.conversation_id
            and m.item_id=json_extract(new.payload_json,'$.payload.itemId')
            and m.turn_id=json_extract(new.payload_json,'$.payload.turnId') and m.completed=1
            and cast(m.body as blob)=cast(json_extract(new.payload_json,'$.payload.text') as blob));
end;
CREATE TRIGGER data_sql_receipt_identity_guard before insert on data_sql_operation_receipts
when exists(select 1 from data_journal_operation_ids where operation_id = new.operation_id)
  or exists(select 1 from data_operation_receipts where operation_id = new.operation_id)
begin
    select raise(abort, 'DATA_OPERATION_KIND_CONFLICT');
end;
CREATE TRIGGER data_journal_batch_identity_guard before insert on agent_journal_batches
when exists(select 1 from data_sql_operation_receipts
    where operation_id = data_journal_operation_id(new.conversation_id, new.batch_id))
begin
    select raise(abort, 'DATA_OPERATION_KIND_CONFLICT');
end;
CREATE TRIGGER data_journal_operation_identity_insert after insert on agent_journal_batches
begin
    insert into data_journal_operation_ids(conversation_id, batch_id, operation_id)
    values(new.conversation_id, new.batch_id,
        data_journal_operation_id(new.conversation_id, new.batch_id))
    on conflict(conversation_id, batch_id) do nothing;
end;
CREATE TRIGGER data_log_receipt_identity_guard before insert on data_operation_receipts
when exists(select 1 from data_sql_operation_receipts where operation_id = new.operation_id)
begin
    select raise(abort, 'DATA_OPERATION_KIND_CONFLICT');
end;
CREATE TRIGGER agent_terminal_queue_pause
 after insert on agent_journal_records
 when json_extract(new.payload_json, '$.payload.type') = 'turnFinished'
  and json_extract(new.payload_json, '$.payload.outcome') in ('failed', 'canceled', 'interrupted')
 begin
    select case when exists (
        select 1 from agent_input_queues
        where conversation_id = new.conversation_id
          and (coalesce(json_extract(snapshot_json, '$.version'), -1) not in (1, 2, 3, 4)
            or json_extract(snapshot_json, '$.conversation') is not new.conversation_id
            or json_extract(snapshot_json, '$.revision') is not revision
            or coalesce(json_type(snapshot_json, '$.paused'), 'missing') not in ('true', 'false')
            or (json_extract(snapshot_json, '$.paused') = 0 and revision >= 9223372036854775807))
    ) then raise(abort, 'invalid queue state during terminal commit') end;
    insert into agent_input_queues(conversation_id, revision, snapshot_json)
    values(new.conversation_id, 1, json_object(
        'version', 1, 'conversation', new.conversation_id, 'revision', 1,
        'paused', json('true'), 'inputs', json_array(), 'preparing', null))
    on conflict(conversation_id) do update set
        revision = agent_input_queues.revision + 1,
        snapshot_json = json_set(agent_input_queues.snapshot_json,
            '$.revision', agent_input_queues.revision + 1, '$.paused', json('true'))
    where json_extract(agent_input_queues.snapshot_json, '$.paused') = 0;
 end;
CREATE TRIGGER agent_compact_hook_contexts_source
before insert on agent_compact_hook_contexts
begin
    select case when not exists (
        select 1 from agent_compaction_hook_audit a
        where a.seq=new.audit_seq and a.conversation_id=new.conversation_id
          and a.turn_id=new.turn_id
          and a.stage='session_start_compact' and a.notification='completed'
          and a.outcome in ('continue','stop')
          and exists (
            with recursive ancestors(id) as (
                select new.window_id
                union
                select c.previous_window_id
                from agent_context_checkpoints c join ancestors parent on c.id=parent.id
                where c.conversation_id=new.conversation_id and c.previous_window_id is not null
            )
            select 1 from ancestors where id=a.operation_id
          )
    ) then raise(abort,'context lacks completed SessionStart') end;
end;
CREATE TRIGGER agent_stop_hook_finish_complete
before insert on agent_stop_hook_finishes
begin
    select case when (select count(*) from agent_stop_hook_handlers where invocation_id=new.invocation_id)
        != (select count(*) from agent_stop_hook_results where invocation_id=new.invocation_id)
        then raise(abort,'stop hook finish lacks handler results') end;
end;
CREATE TRIGGER agent_stop_hook_result_before_finish
before insert on agent_stop_hook_results
when exists(select 1 from agent_stop_hook_finishes where invocation_id=new.invocation_id)
begin select raise(abort,'stop hook already finished'); end;
CREATE TRIGGER agent_stop_hook_handler_before_finish
before insert on agent_stop_hook_handlers
when exists(select 1 from agent_stop_hook_finishes where invocation_id=new.invocation_id)
begin select raise(abort,'stop hook already finished'); end;
CREATE TRIGGER agent_stop_hook_admissions_immutable before update on agent_stop_hook_admissions
begin select raise(abort,'stop hook admission is immutable'); end;
CREATE TRIGGER agent_stop_hook_handlers_immutable before update on agent_stop_hook_handlers
begin select raise(abort,'stop hook handler is immutable'); end;
CREATE TRIGGER agent_stop_hook_results_immutable before update on agent_stop_hook_results
begin select raise(abort,'stop hook result is immutable'); end;
CREATE TRIGGER agent_stop_hook_finishes_immutable before update on agent_stop_hook_finishes
begin select raise(abort,'stop hook finish is immutable'); end;
CREATE TRIGGER agent_stop_hook_admissions_no_delete before delete on agent_stop_hook_admissions
when exists(select 1 from agent_conversations where id=old.conversation_id)
begin select raise(abort,'stop hook admission cannot be deleted'); end;
CREATE TRIGGER agent_stop_hook_handlers_no_delete before delete on agent_stop_hook_handlers
when exists(select 1 from agent_stop_hook_admissions where invocation_id=old.invocation_id)
begin select raise(abort,'stop hook handler cannot be deleted'); end;
CREATE TRIGGER agent_stop_hook_results_no_delete before delete on agent_stop_hook_results
when exists(select 1 from agent_stop_hook_admissions where invocation_id=old.invocation_id)
begin select raise(abort,'stop hook result cannot be deleted'); end;
CREATE TRIGGER agent_stop_hook_finishes_no_delete before delete on agent_stop_hook_finishes
when exists(select 1 from agent_stop_hook_admissions where invocation_id=old.invocation_id)
begin select raise(abort,'stop hook finish cannot be deleted'); end;
CREATE TRIGGER paper_reading_profile_selection_revisions_no_delete
before delete on paper_reading_profile_selection_revisions
when not exists(select 1 from literature_cleanup_rows
    where table_name='paper_reading_profile_selection_revisions' and row_key=old.rowid)
begin
    select raise(abort, 'reading profile selection revisions are immutable');
end;
CREATE TRIGGER reference_record_revisions_no_delete
before delete on reference_record_revisions
when not exists(select 1 from literature_cleanup_rows
    where table_name='reference_record_revisions' and row_key=old.rowid)
begin
    select raise(abort, 'reference record revisions are immutable');
end;
CREATE TRIGGER evidence_matrix_cell_revisions_no_delete
before delete on evidence_matrix_cell_revisions
when not exists(select 1 from literature_cleanup_rows
    where table_name='evidence_matrix_cell_revisions' and row_key=old.rowid)
begin
    select raise(abort, 'evidence matrix cell revisions are immutable');
end;
CREATE TRIGGER ai_evidence_inspections_no_delete
before delete on ai_evidence_inspections
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_evidence_inspections' and row_key=old.rowid)
begin
    select raise(abort, 'ai evidence inspections are immutable');
end;
CREATE TRIGGER ai_overview_profile_runs_no_delete
before delete on ai_overview_profile_runs
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_overview_profile_runs' and row_key=old.rowid)
begin
    select raise(abort, 'AI overview profile contexts are immutable');
end;
CREATE TRIGGER ai_matrix_synthesis_inputs_no_delete
before delete on ai_matrix_synthesis_input_cells
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_matrix_synthesis_input_cells' and row_key=old.rowid)
begin
    select raise(abort, 'AI matrix synthesis inputs are immutable');
end;
CREATE TRIGGER ai_citation_assessments_no_delete
before delete on ai_citation_assessments
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_citation_assessments' and row_key=old.rowid)
begin
    select raise(abort, 'ai citation assessments are immutable');
end;
CREATE TRIGGER ai_overview_confirmation_batches_no_delete
before delete on ai_overview_confirmation_batches
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_overview_confirmation_batches' and row_key=old.rowid)
begin
    select raise(abort, 'AI overview confirmation batches are immutable');
end;
CREATE TRIGGER ai_overview_confirmation_undos_no_delete
before delete on ai_overview_confirmation_undos
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_overview_confirmation_undos' and row_key=old.rowid)
begin
    select raise(abort, 'AI overview confirmation undos are immutable');
end;
CREATE TRIGGER ai_paper_review_confirmation_batches_no_delete
before delete on ai_paper_review_confirmation_batches
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_paper_review_confirmation_batches' and row_key=old.rowid)
begin
    select raise(abort, 'AI paper review confirmation batches are immutable');
end;
CREATE TRIGGER ai_paper_review_metadata_confirmations_no_delete
before delete on ai_paper_review_metadata_confirmations
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_paper_review_metadata_confirmations' and row_key=old.rowid)
begin
    select raise(abort, 'AI paper review metadata confirmations are immutable');
end;
CREATE TRIGGER ai_paper_review_overview_batch_links_no_delete
before delete on ai_paper_review_overview_batch_links
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_paper_review_overview_batch_links' and row_key=old.rowid)
begin
    select raise(abort, 'AI paper review overview links are immutable');
end;
CREATE TRIGGER ai_paper_review_metadata_confirmation_undos_no_delete
before delete on ai_paper_review_metadata_confirmation_undos
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_paper_review_metadata_confirmation_undos' and row_key=old.rowid)
begin
    select raise(abort, 'AI paper review metadata undos are immutable');
end;
CREATE TRIGGER ai_paper_review_confirmation_undos_no_delete
before delete on ai_paper_review_confirmation_undos
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_paper_review_confirmation_undos' and row_key=old.rowid)
begin
    select raise(abort, 'AI paper review undos are immutable');
end;
CREATE TRIGGER paper_concept_assertion_revisions_no_delete
before delete on paper_concept_assertion_revisions
when not exists(select 1 from literature_cleanup_rows
    where table_name='paper_concept_assertion_revisions' and row_key=old.rowid)
begin
    select raise(abort, 'paper concept assertion revisions are immutable');
end;
CREATE TRIGGER ai_overview_template_runs_no_delete
before delete on ai_overview_template_runs
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_overview_template_runs' and row_key=old.rowid)
begin
    select raise(abort, 'overview template snapshots are immutable');
end;
CREATE TRIGGER ai_overview_field_confirmations_no_delete
before delete on ai_overview_field_confirmations
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_overview_field_confirmations' and row_key=old.rowid)
begin
    select raise(abort, 'AI overview field confirmations are immutable');
end;
CREATE TRIGGER ai_overview_field_review_resets_no_delete
before delete on ai_overview_field_review_resets
when not exists(select 1 from literature_cleanup_rows
    where table_name='ai_overview_field_review_resets' and row_key=old.rowid)
begin
    select raise(abort, 'reading field review resets are immutable');
end;
CREATE TRIGGER agent_legacy_import_guard_insert
after insert on agent_paper_reading_history_migrations
when new.status='pending'
begin
    insert into agent_legacy_import_recovery_guards(conversation_id) values(new.conversation_id)
    on conflict(conversation_id) do nothing;
end;
CREATE TRIGGER agent_legacy_import_guard_pending_update
after update of status, conversation_id on agent_paper_reading_history_migrations
when new.status='pending'
begin
    insert into agent_legacy_import_recovery_guards(conversation_id) values(new.conversation_id)
    on conflict(conversation_id) do nothing;
end;
CREATE TRIGGER agent_legacy_import_guard_complete
after update of status, conversation_id on agent_paper_reading_history_migrations
when old.status='pending' and new.status='complete' and old.conversation_id=new.conversation_id
begin
    delete from agent_legacy_import_recovery_guards where conversation_id=old.conversation_id;
end;
CREATE TRIGGER content_object_gc_docling_parse_run_insert
after insert on docling_parse_runs
begin
    delete from content_object_gc_candidates where content_sha256 = new.content_sha256;
end;
CREATE TRIGGER content_object_gc_docling_parse_run_delete
after delete on docling_parse_runs
when not exists (
    select 1 from content_object_references where content_sha256 = old.content_sha256
)
begin
    insert into content_object_gc_candidates (
        content_sha256, unreferenced_since, not_before, reason
    ) values (
        old.content_sha256,
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
        strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),
        'live_reference_removed'
    ) on conflict(content_sha256) do nothing;
end;
CREATE TRIGGER citation_binding_source_removed
after update of literature_item_id on citation_bindings
when new.literature_item_id is null
begin
    update citation_bindings set state = 'missing_source',
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    where manuscript_id = new.manuscript_id and source_item_id = new.source_item_id;
end;
CREATE TRIGGER agent_workspace_discard_fences_authorization
before update of state on agent_execution_workspaces
when new.state != 'revoked' and exists(select 1 from agent_workspace_discards d
    where d.conversation_id = old.conversation_id and d.request_id = old.request_id)
begin
    select raise(abort, 'discarded workspace authority');
end;
CREATE TRIGGER agent_workspace_discard_fences_identity
before update of conversation_id, request_id, turn_id, context_snapshot_id, resource_id,
    lease_id, manifest_hash, manifest_json on agent_execution_workspaces
when exists(select 1 from agent_workspace_discards d
    where d.conversation_id = old.conversation_id and d.request_id = old.request_id)
begin
    select raise(abort, 'discarding workspace identity');
end;
CREATE TRIGGER agent_workspace_discard_fences_preparation
before insert on agent_execution_workspaces
when exists(select 1 from agent_workspace_discards d
    where (d.conversation_id = new.conversation_id and d.request_id = new.request_id)
       or d.lease_id = new.lease_id)
begin
    select raise(abort, 'discarded workspace');
end;
CREATE TRIGGER agent_workspace_discard_preserves_pending_binding
before delete on agent_execution_workspaces
when exists(select 1 from agent_workspace_discards d
    where d.conversation_id = old.conversation_id and d.request_id = old.request_id
      and d.state = 'pending')
  and not exists(select 1 from agent_force_delete_markers m
    where m.conversation_id=old.conversation_id)
begin
    select raise(abort, 'pending workspace discard');
end;
CREATE TRIGGER agent_workspace_discard_identity_immutable
before update of operation_id, conversation_id, request_id, turn_id, context_snapshot_id,
    resource_id, lease_id, environment_id, manifest_hash, inventory_hash, created_at
on agent_workspace_discards
begin
    select raise(abort, 'immutable workspace discard');
end;
CREATE TRIGGER agent_workspace_discard_retained
before delete on agent_workspace_discards
when not exists(select 1 from agent_force_delete_markers m
    where m.conversation_id=old.conversation_id)
begin
    select raise(abort, 'retained workspace discard');
end;
CREATE TRIGGER agent_workspace_discard_terminal
before update of state, completed_at on agent_workspace_discards
when old.state = 'complete' or new.state != 'complete'
begin
    select raise(abort, 'terminal workspace discard');
end;
CREATE TRIGGER agent_change_set_baseline_immutable
before update of baseline_json on agent_change_sets
begin select raise(abort, 'immutable proposal baseline'); end;
CREATE TRIGGER agent_change_sets_immutable
before update of id, conversation_id, request_id, turn_id, context_snapshot_id,
    resource_id, lease_id, manifest_hash, inventory_hash, schema_version, created_at
on agent_change_sets
begin select raise(abort, 'immutable change set'); end;
CREATE TRIGGER agent_change_sets_submission_insert
before insert on agent_change_sets
when not exists(select 1 from agent_submissions s
    where s.conversation_id=new.conversation_id and s.request_id=new.request_id
      and s.turn_id=new.turn_id and s.context_snapshot_id=new.context_snapshot_id)
begin select raise(abort, 'missing proposal submission'); end;
CREATE TRIGGER agent_editor_restorations_admission
before insert on agent_editor_restorations
when new.result_revision is not null or not exists(
    select 1 from agent_proposal_application_files f
    join agent_proposal_applications a on a.id=f.application_id
    where f.application_id=new.application_id and f.relative_path=new.relative_path
      and a.status='recovery_required' and f.target_kind='editor' and f.phase='acknowledged'
      and ((f.expected_editor_session=new.editor_session and f.result_editor_revision=new.expected_revision)
        or (a.direction='undo' and f.expected_editor_session!=new.editor_session
          and exists(select 1 from agent_proposal_undos u
            join agent_proposal_applications original on original.id=u.original_operation_id
            join agent_change_sets source on source.id=a.change_set_id
            where u.operation_id=a.id and original.direction='apply' and original.status='applied'))
        or (a.direction='apply' and f.expected_editor_session!=new.editor_session
          and exists(select 1 from agent_change_sets source
            join agent_change_set_files cf on cf.change_set_id=source.id and cf.relative_path=f.relative_path
            where source.id=a.change_set_id)))
)
begin select raise(abort,'editor restoration requires confirmed edit and recovery owner'); end;
CREATE TRIGGER agent_workspace_file_delivery_prepared
after insert on agent_execution_workspaces
begin
    insert into agent_workspace_file_deliveries(conversation_id, request_id, resource_id)
    values(new.conversation_id, new.request_id, new.resource_id);
end;
CREATE TRIGGER agent_workspace_delivery_proofs_immutable
before update on agent_workspace_delivery_proofs
begin select raise(abort, 'delivery proof is immutable'); end;
CREATE TRIGGER agent_workspace_delivery_proofs_no_delete
before delete on agent_workspace_delivery_proofs
when exists(select 1 from agent_submissions where conversation_id=old.conversation_id and request_id=old.request_id)
begin select raise(abort, 'delivery proof cannot be deleted'); end;
CREATE TRIGGER agent_workspace_delivery_tool_calls_immutable
before update on agent_workspace_delivery_tool_calls
begin select raise(abort, 'delivery tool call is immutable'); end;
CREATE TRIGGER agent_workspace_delivery_tool_calls_no_delete
before delete on agent_workspace_delivery_tool_calls
when exists(select 1 from agent_workspace_delivery_proofs where delivery_id=old.delivery_id)
begin select raise(abort, 'delivery tool call cannot be deleted'); end;
CREATE TRIGGER agent_workspace_delivery_results_immutable
before update on agent_workspace_delivery_results
begin select raise(abort, 'delivery result is immutable'); end;
CREATE TRIGGER agent_workspace_delivery_results_no_delete
before delete on agent_workspace_delivery_results
when exists(select 1 from agent_workspace_delivery_tool_calls where delivery_id=old.delivery_id)
begin select raise(abort, 'delivery result cannot be deleted'); end;
CREATE TRIGGER agent_workspace_generation_identity_immutable
before update of conversation_id,request_id,generation,turn_id,context_snapshot_id,resource_id,lease_id,manifest_hash,manifest_json,predecessor_delivery_id on agent_workspace_generations
begin select raise(abort,'workspace generation identity is immutable'); end;
CREATE TRIGGER agent_workspace_generation_no_delete
before delete on agent_workspace_generations
when exists(select 1 from agent_submissions where conversation_id=old.conversation_id and request_id=old.request_id)
begin select raise(abort,'workspace generation cannot be deleted'); end;
CREATE TRIGGER agent_workspace_generation_state_guard
before update of state on agent_workspace_generations
when not (new.state=old.state or new.state='revoked'
    or (old.state='preparing' and new.state='prepared')
    or (old.state='prepared' and new.state='approved'))
begin select raise(abort,'invalid workspace generation state'); end;
CREATE TRIGGER agent_workspace_generation_turn_finished
after insert on agent_journal_records
when json_extract(new.payload_json,'$.payload.type')='turnFinished'
begin
    update agent_workspace_generations set state='revoked'
    where conversation_id=new.conversation_id and turn_id=json_extract(new.payload_json,'$.payload.turnId');
end;

-- Initial seed rows
INSERT INTO "note_index_state" ("id", "schema_version", "state", "last_rebuilt_at", "last_error_code") VALUES (1, 1, 'dirty', NULL, NULL);
INSERT INTO "content_gc_state" ("id", "backfill_status", "backfill_cursor", "job_state", "last_mark_at", "last_sweep_at", "last_success_count", "last_success_bytes", "last_error_code", "updated_at") VALUES (1, 'pending', NULL, 'idle', NULL, NULL, 0, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "reading_profiles" ("id", "version", "profile_kind", "label", "description", "field_kinds_json", "review_status", "created_at") VALUES ('generic_overview', 1, 'generic', '通用阅读', '适合尚未确定论文类型时的基础阅读框架。', '["research_question","approach","key_result","conclusion","limitation","open_question"]', 'approved', '2026-08-04T00:00:00Z');
INSERT INTO "reading_profiles" ("id", "version", "profile_kind", "label", "description", "field_kinds_json", "review_status", "created_at") VALUES ('technical_empirical', 1, 'technical_empirical', '技术／实证', '关注研究问题、方法或系统、关键结果、结论、局限和开放问题。', '["research_question","approach","key_result","conclusion","limitation","open_question"]', 'approved', '2026-08-04T00:00:00Z');
INSERT INTO "reading_profiles" ("id", "version", "profile_kind", "label", "description", "field_kinds_json", "review_status", "created_at") VALUES ('philosophical_conceptual', 1, 'philosophical_conceptual', '哲学／概念', '关注核心问题、论证、异议、回应、结论和开放问题。', '["research_question","argument","objection","response","conclusion","open_question"]', 'approved', '2026-08-04T00:00:00Z');
INSERT INTO "llm_provider_configs" ("provider_id", "enabled", "base_url", "timeout_ms", "updated_at") VALUES ('deepseek', 0, '', 60000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "llm_provider_configs" ("provider_id", "enabled", "base_url", "timeout_ms", "updated_at") VALUES ('qwen', 0, '', 60000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "llm_provider_configs" ("provider_id", "enabled", "base_url", "timeout_ms", "updated_at") VALUES ('openai', 1, '', 120000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "docling_settings" ("id", "enabled", "conda_environment", "default_port", "fallback_start_port", "fallback_end_port", "idle_shutdown_ms", "request_timeout_ms", "updated_at", "model_manifest_url") VALUES (1, 1, 'research', 5001, 5010, 5099, 1200000, 300000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'http://127.0.0.1:4174/models/docling/latest.json');
INSERT INTO "collection_state" ("id", "revision") VALUES (1, 0);
INSERT INTO "collection_relation_types" ("id", "name", "inverse_name", "directed", "built_in") VALUES ('sub-field', 'sub-field', '包含子领域', 1, 1);
INSERT INTO "collection_relation_types" ("id", "name", "inverse_name", "directed", "built_in") VALUES ('related-field', 'related-field', 'related-field', 0, 1);
INSERT INTO "nal_state" ("id", "revision", "legacy_imported", "relation_semantics_version") VALUES (1, 1, 0, 0);
INSERT INTO "nal_query_collections" ("id", "revision", "definitions", "cache", "legacy_imported") VALUES (1, 0, '[]', NULL, 0);
INSERT INTO "note_page_catalog_state" ("id", "generation") VALUES (1, 0);
INSERT INTO "note_catalog_search_state" ("id", "generation") VALUES (1, 0);
INSERT INTO "note_catalog_order_state" ("id", "collation_version", "time_version") VALUES (1, 'duckdb-wasm-1.32.0/icu-66.1/zh-CN/kn-primary/hex-bytes/v1', 'rfc3339-utc-ms-floor-v1');
INSERT INTO "writing_note_catalog_state" ("id", "generation", "projection_version") VALUES (1, 0, 'writing-note-text/v1');
INSERT INTO "writing_note_catalog_counts" ("status", "state", "count") VALUES ('active', 'pending', 0);
INSERT INTO "writing_note_catalog_counts" ("status", "state", "count") VALUES ('active', 'ready', 0);
INSERT INTO "writing_note_catalog_counts" ("status", "state", "count") VALUES ('active', 'error', 0);
INSERT INTO "writing_note_catalog_counts" ("status", "state", "count") VALUES ('archived', 'pending', 0);
INSERT INTO "writing_note_catalog_counts" ("status", "state", "count") VALUES ('archived', 'ready', 0);
INSERT INTO "writing_note_catalog_counts" ("status", "state", "count") VALUES ('archived', 'error', 0);
INSERT INTO "data_projection_control" ("singleton", "coalesce_text") VALUES (1, 0);
INSERT INTO "ai_provider_settings" ("provider_id", "provider_kind", "enabled", "base_url", "region", "model_id", "thinking_mode", "timeout_ms", "updated_at") VALUES ('fixture-generation', 'generation', 1, '', 'local', 'fixture-v1', 'disabled', 5000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "ai_provider_settings" ("provider_id", "provider_kind", "enabled", "base_url", "region", "model_id", "thinking_mode", "timeout_ms", "updated_at") VALUES ('deepseek', 'generation', 0, 'https://api.deepseek.com', '', '', 'disabled', 60000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "ai_provider_settings" ("provider_id", "provider_kind", "enabled", "base_url", "region", "model_id", "thinking_mode", "timeout_ms", "updated_at") VALUES ('qwen-embedding', 'embedding', 0, '', '', '', 'disabled', 60000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "ai_provider_settings" ("provider_id", "provider_kind", "enabled", "base_url", "region", "model_id", "thinking_mode", "timeout_ms", "updated_at") VALUES ('openai', 'generation', 0, '', '', '', 'disabled', 120000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "ai_provider_settings" ("provider_id", "provider_kind", "enabled", "base_url", "region", "model_id", "thinking_mode", "timeout_ms", "updated_at") VALUES ('qwen', 'generation', 0, '', '', '', 'disabled', 60000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO "knowledge_map_state" ("singleton", "legacy_imported", "themes_revision") VALUES (1, 0, 0);
