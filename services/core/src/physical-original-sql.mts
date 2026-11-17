// Exact original production SQL literal bytes; no tests, no schema changes. Workbench c54f796.
export const PHYSICAL_SQL = {
  "content/gc.rs:recover_quarantine": [
    "select relative_path from content_objects where sha256 = ?1"
  ],
  "content/gc.rs:sweep_candidates_with_hook": [
    "select g.content_sha256, c.relative_path, c.byte_size\n             from content_object_gc_candidates g\n             join content_objects c on c.sha256 = g.content_sha256\n             where (?1 = 1 or julianday(g.not_before) <= julianday('now'))\n             order by g.not_before, g.content_sha256",
    "delete from content_object_gc_candidates where content_sha256 = ?1",
    "delete from content_objects where sha256 = ?1\n                 and not exists(select 1 from content_object_references where content_sha256 = ?1)",
    "delete from content_object_gc_candidates where content_sha256 = ?1",
    "update content_gc_state set last_sweep_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),\n             last_success_count = ?1, last_success_bytes = ?2, job_state = 'idle',\n             last_error_code = null, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where id = 1"
  ],
  "content/gc.rs:set_persistent_job_state": [
    "update content_gc_state set job_state = ?1, last_error_code = ?2,\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = 1"
  ],
  "content/mod.rs:run_scheduled_maintenance_pass": [
    "select\n                           (backfill_status <> 'complete' or last_mark_at is null),\n                           (last_mark_at is not null\n                            and julianday(last_mark_at) <= julianday('now', '-1 day')\n                            and (last_sweep_at is null\n                              or julianday(last_sweep_at) <= julianday('now', '-1 day')))\n                         from content_gc_state where id = 1"
  ],
  "content/pdf_objects.rs:publish_pdf": [
    "insert into content_objects (sha256, relative_path, mime_type, byte_size, created_at)\n         values (?1, ?2, 'application/pdf', ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n         on conflict(sha256) do nothing"
  ],
  "content/pdf_objects.rs:cleanup_unregistered_after_error": [
    "select exists(select 1 from content_objects where sha256=?1)"
  ],
  "content/references.rs:ensure_backfill_complete": [
    "select backfill_status, last_error_code from content_gc_state where id = 1"
  ],
  "content/references.rs:has_references": [
    "select exists(select 1 from content_object_references where content_sha256 = ?1)"
  ],
  "content/references.rs:reconcile_candidates": [
    "delete from content_object_gc_candidates\n         where exists(select 1 from content_object_references r\n                      where r.content_sha256 = content_object_gc_candidates.content_sha256)",
    "insert into content_object_gc_candidates (\n             content_sha256, unreferenced_since, not_before, reason\n         )\n         select c.sha256,\n                strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),\n                strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days'),\n                'reconciliation'\n         from content_objects c\n         where not exists(select 1 from content_object_references r where r.content_sha256 = c.sha256)\n           and not exists(select 1 from content_object_gc_candidates g where g.content_sha256 = c.sha256)\n         order by c.sha256 limit ?1",
    "update content_gc_state set last_mark_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = 1"
  ],
  "content/references.rs:storage_report": [
    "with classified as (\n           select c.sha256, c.byte_size,\n             exists(select 1 from content_object_references r\n                    where r.content_sha256 = c.sha256 and r.role <> 'history_asset') as has_current,\n             exists(select 1 from content_object_references r\n                    where r.content_sha256 = c.sha256 and r.role = 'history_asset') as has_history,\n             (select not_before from content_object_gc_candidates g where g.content_sha256 = c.sha256) as not_before\n           from content_objects c\n         )\n         select count(*), coalesce(sum(byte_size), 0),\n           coalesce(sum(has_current), 0), coalesce(sum(case when has_current then byte_size else 0 end), 0),\n           coalesce(sum(case when not has_current and has_history then 1 else 0 end), 0),\n           coalesce(sum(case when not has_current and has_history then byte_size else 0 end), 0),\n           coalesce(sum(case when not has_current and not has_history and julianday(not_before) > julianday('now') then 1 else 0 end), 0),\n           coalesce(sum(case when not has_current and not has_history and julianday(not_before) > julianday('now') then byte_size else 0 end), 0),\n           coalesce(sum(case when not has_current and not has_history and julianday(not_before) <= julianday('now') then 1 else 0 end), 0),\n           coalesce(sum(case when not has_current and not has_history and julianday(not_before) <= julianday('now') then byte_size else 0 end), 0)\n         from classified",
    "select count(*), coalesce(sum(c.byte_size), 0) from content_objects c\n         where exists(\n           select 1 from note_revision_assets a\n           join note_revisions r on r.id = a.revision_id\n           where a.content_sha256 = c.sha256 and r.is_pinned = 1\n         )",
    "select backfill_status, last_mark_at, last_sweep_at, last_success_count,\n                last_success_bytes, last_error_code from content_gc_state where id = 1"
  ],
  "content/references.rs:record_candidate_error": [
    "update content_object_gc_candidates set attempt_count = attempt_count + 1,\n             last_attempt_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), last_error_code = ?2,\n             not_before = strftime('%Y-%m-%dT%H:%M:%fZ', 'now',\n                 printf('+%d minutes', min(1440, 5 * (attempt_count + 1))))\n         where content_sha256 = ?1"
  ]
} as const;
