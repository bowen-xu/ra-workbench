-- Migration 249: allow plugin-declared candidate kinds in Core's AI ledger
-- (`ai_candidates`). Candidate kinds follow the declared-kind identifier shape
-- (`[A-Za-z][A-Za-z0-9_.:-]{0,63}`) established by migrations 245-247, and
-- `schema_version` accepts positive integer versions (>= 1).
-- Foreign keys are disabled only for the rebuild and checked before commit.
create temporary table ai_candidates_0249 as
select id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision,
       review_state, validation_status, original_payload_hash, created_at, updated_at
from ai_candidates;
drop table ai_candidates;
create table "ai_candidates" (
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
insert into ai_candidates(id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision,
       review_state, validation_status, original_payload_hash, created_at, updated_at)
select id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision,
       review_state, validation_status, original_payload_hash, created_at, updated_at
from ai_candidates_0249;
drop table ai_candidates_0249;
create index ai_candidates_review_idx on ai_candidates(review_state, updated_at desc);
