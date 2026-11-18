// Exact original text-tools production SQL literal bytes, Workbench c54f796.
export const TEXT_SQL={
  "note/effects.rs:expand": [
    "with recursive subtree(id) as(select ?1 union all select p.id from note_pages p join subtree s on p.parent_page_id=s.id where p.status='active') select id from subtree",
    "select parent_page_id from note_pages where id=?1 and status='active'"
  ],
  "note_review/hbs.rs:legacy_hbs_checkpoint": [
    "select notes_json from agent_note_patch_snapshots where conversation_id=?1 and proposal_id=?2 order by generation desc limit 1"
  ],
  "addresses.rs:note_node": [
    "select id,parent_page_id from note_pages where id=?1"
  ],
  "addresses.rs:resolve_view": [
    "select page_id from reading_note_sources where block_id=?1",
    "select exists(select 1 from manuscripts where id=?1)",
    "select exists(select 1 from bibliographic_items where id=?1 and trashed_at is null)"
  ],
  "decision_requests.rs:run": [
    "select input_sha256,owner_boot,owner_pid,state,error from agent_note_decision_requests where request_id=?1",
    "update agent_note_decision_requests set owner_boot=?2,owner_pid=?3 where request_id=?1",
    "insert into agent_note_decision_requests(request_id,conversation_id,input_sha256,owner_boot,owner_pid,state) values(?1,?2,?3,?4,?5,'running')",
    "update agent_note_decision_requests set state='complete',error=null where request_id=?1",
    "update agent_note_decision_requests set state='failed',error=?2 where request_id=?1"
  ],
  "decisions.rs:active": [
    "select exists(select 1 from agent_conversations where id=?1 and archived=0)"
  ],
  "decisions.rs:group_for_edit": [
    "select generation,candidate_json from agent_note_patch_candidates where conversation_id=?1 and proposal_id=?2 and (state='pending' or (?3 and state='accepted' and persistence_version=2)) order by page_id"
  ],
  "decisions.rs:review_for_page": [
    "select proposal_id from agent_note_patch_candidates where conversation_id=?1 and state='pending' and (?2 is null or page_id=?2) order by generation desc limit 1"
  ],
  "decisions.rs:agent_note_text_patch_conversations": [
    "select distinct p.conversation_id from agent_note_patch_candidates p join agent_conversations c on c.id=p.conversation_id where p.page_id=?1 and p.state in ('pending','accepted') and c.archived=0 order by p.conversation_id"
  ],
  "decisions.rs:review_selected": [
    "select proposal_id from agent_note_patch_decisions where conversation_id=?1 order by rowid desc limit 1",
    "select result_json from agent_note_patch_decisions where conversation_id=?1 and proposal_id=?2 order by rowid desc limit 1",
    "select exists(select 1 from agent_text_patch_calls c,json_each(c.results_json,'$.targets') t where c.conversation_id=?1 and coalesce(json_extract(t.value,'$.changeId'),json_extract(t.value,'$.proposalId'))=?2)"
  ],
  "decisions.rs:execute": [
    "select result_json from agent_note_patch_decisions where conversation_id=?1 and proposal_id=?2 and action='accept' and coalesce(json_extract(result_json,'$.generation'),0)=?3 order by rowid desc limit 1"
  ],
  "decisions.rs:decide_in": [
    "update agent_note_patch_candidates set state=?3 where conversation_id=?1 and proposal_id=?2",
    "update agent_note_patch_candidates set candidate_json=?3 where conversation_id=?1 and page_id=?2",
    "delete from agent_note_patch_assets where conversation_id=?1 and page_id in(select page_id from agent_note_patch_candidates where conversation_id=?1 and proposal_id=?2)"
  ],
  "decisions.rs:existing": [
    "select conversation_id,proposal_id,result_json from agent_note_patch_decisions where request_id=?1"
  ],
  "decisions.rs:persist": [
    "insert into agent_note_patch_decisions(request_id,conversation_id,proposal_id,action,result_json) values(?1,?2,?3,?4,?5)"
  ],
  "decisions.rs:undo": [
    "select result_json from agent_note_patch_decisions where conversation_id=?1 and proposal_id=?2 and action='accept' and coalesce(json_extract(result_json,'$.generation'),0)=?3 order by rowid desc limit 1",
    "update agent_note_patch_candidates set state='undone' where conversation_id=?1 and proposal_id=?2"
  ],
  "decisions/authorization.rs:authorize": [
    "select request_id from agent_submissions where conversation_id=?1 order by rowid desc limit 1"
  ],
  "file.rs:query": [
    "select results_json from agent_text_patch_calls where conversation_id=?1 and request_id=?2 and state='complete'"
  ],
  "journal.rs:remember": [
    "select exists(select 1 from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2 and path=?3 and version=?4)",
    "insert into agent_text_read_scopes(conversation_id,scope_request_id,path,version,snapshot_json) values(?1,?2,?3,?4,?5) on conflict(conversation_id,scope_request_id,path) do update set version=excluded.version,snapshot_json=excluded.snapshot_json"
  ],
  "journal.rs:lookup_sql": [
    "select input_sha256,state,results_json from agent_text_patch_calls where conversation_id=?1 and request_id=?2"
  ],
  "journal.rs:insert_sql": [
    "insert into agent_text_patch_calls(conversation_id,request_id,input_sha256,state,results_json) values(?1,?2,?3,'running','{\"status\":\"unknown\",\"targets\":[]}')"
  ],
  "journal.rs:record_sql": [
    "update agent_text_patch_calls set results_json=?3,state=?4 where conversation_id=?1 and request_id=?2"
  ],
  "mod.rs:version": [
    "select exists(select 1 from sqlite_master where type='table' and name='agent_text_tool_contracts')",
    "select version from agent_text_tool_contracts where conversation_id=?1 and request_id=?2"
  ],
  "mod.rs:current_contract": [
    "select version from agent_text_tool_contracts where conversation_id=?1 and request_id=?2"
  ],
  "note.rs:model_eligible": [
    "select exists(select 1 from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='turnFinished' and json_extract(payload_json,'$.payload.turnId')=?2)"
  ],
  "note.rs:authorize": [
    "select exists(select 1 from agent_conversations where id=?1 and archived=0)"
  ],
  "note.rs:authorize_restore": [
    "select exists(select 1 from note_pages where id=?1)"
  ],
  "note.rs:snapshot": [
    "select generation from agent_note_patch_candidates where conversation_id=?1 and page_id=?2 and state='pending'"
  ],
  "note.rs:prepare": [
    "select exists(select 1 from note_pages where id=?1)",
    "select coalesce(max(position),-1)+1 from note_pages where parent_page_id is ?1"
  ],
  "note/backend.rs:commit": [
    "select coalesce(max(generation),0) from agent_note_patch_candidates where conversation_id=?1",
    "select coalesce(max(generation),0) from agent_note_patch_candidates where conversation_id=?1",
    "select coalesce(max(generation),0)+1 from agent_note_patch_candidates where conversation_id=?1",
    "update agent_note_patch_candidates set state='rejected' where conversation_id=?1 and page_id=?2",
    "delete from agent_note_patch_assets where conversation_id=?1 and page_id=?2",
    "insert into agent_note_patch_candidates(conversation_id,page_id,proposal_id,generation,baseline_json,candidate_json,state,persistence_version) values(?1,?2,?3,?4,?5,?6,'pending',2) on conflict(conversation_id,page_id) do update set proposal_id=excluded.proposal_id,generation=excluded.generation,baseline_json=excluded.baseline_json,candidate_json=excluded.candidate_json,state='pending',persistence_version=2"
  ],
  "note/backend.rs:signature": [
    "select page_id,proposal_id,generation,candidate_json from agent_note_patch_candidates where conversation_id=?1 and state='pending' order by page_id"
  ],
  "note/delivery.rs:read": [
    "select results_json from agent_text_patch_calls where conversation_id=?1 and request_id=?2 and state='complete'",
    "select notes_json from agent_note_patch_snapshots where conversation_id=?1 and proposal_id=?2 and generation=?3"
  ],
  "note/effects.rs:modernize": [
    "with recursive subtree(id) as(select ?1 union all select p.id from note_pages p join subtree s on p.parent_page_id=s.id where p.status='active') select id from subtree",
    "select parent_page_id from note_pages where id=?1 and status='active'"
  ],
  "note/receipt.rs:query": [
    "select state,results_json from agent_text_patch_calls where conversation_id=?1 and request_id=?2"
  ],
  "note/resources.rs:authorized_attachment": [
    "select exists(select 1 from agent_evidence_images where id=?1 and content_sha256=?2 and media_type=?3 and byte_size=?4)",
    "select a.item_id from attachments a join bibliographic_items i on i.id=a.item_id where a.id=?1 and i.trashed_at is null",
    "select content_sha256 from attachments where id=?1"
  ],
  "note/resources.rs:validate": [
    "select exists(select 1 from content_objects where sha256=?1)",
    "select b.page_id from note_block_assets a join note_blocks b on b.id=a.block_id where a.content_sha256=?1",
    "select exists(select 1 from agent_note_patch_assets where conversation_id=?1 and content_sha256=?2)",
    "select page_id from reading_note_sources where block_id=?1"
  ],
  "note/resources.rs:retain_assets": [
    "delete from agent_note_patch_assets where conversation_id=?1 and page_id=?2",
    "insert into agent_note_patch_assets(conversation_id,page_id,content_sha256) values(?1,?2,?3)"
  ],
  "note/scope.rs:restorable": [
    "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind=?2 and b.resource_id=?3 and c.archived=0)"
  ],
  "note/storage.rs:pending_alias_targets": [
    "select page_id from agent_note_patch_candidates where conversation_id=?1 and state='pending' and (json_extract(candidate_json,'$.path')=?2 or json_extract(candidate_json,'$.originalPath')=?2)"
  ],
  "note/storage.rs:pending_for_targets": [
    "select candidate_json from agent_note_patch_candidates where conversation_id=?1 and state='pending' and proposal_id in (select proposal_id from agent_note_patch_candidates where conversation_id=?1 and state='pending' and page_id in(select value from json_each(?2))) order by page_id"
  ],
  "note/storage.rs:pending": [
    "select candidate_json from agent_note_patch_candidates where conversation_id=?1 and state='pending' order by page_id"
  ],
  "note_review/creation.rs:settle_published_creation": [
    "select generation,candidate_json from agent_note_patch_candidates where conversation_id=?1 and proposal_id=?2 and page_id=?3 and state in ('pending','accepted') and persistence_version=2",
    "update agent_note_patch_candidates set candidate_json=?4,state='accepted' where conversation_id=?1 and proposal_id=?2 and page_id=?3"
  ],
  "note_review/hbs.rs:active": [
    "select conversation_id,proposal_id,candidate_json from agent_note_patch_candidates where page_id=?1 and (state='pending' or (state='accepted' and persistence_version=2)) order by rowid"
  ],
  "note_review/hbs.rs:document": [
    "select notes_json from agent_note_patch_snapshots where conversation_id=?1 and proposal_id=?2 order by generation desc limit 1"
  ],
  "note_review/hbs.rs:synchronize_hbs_commit": [
    "update agent_note_patch_candidates set candidate_json=?4,state=?5,persistence_version=2 where conversation_id=?1 and page_id=?2 and proposal_id=?3"
  ],
  "note_review/history.rs:existing": [
    "select input_sha256,result_json from agent_note_review_receipts where request_id=?1"
  ],
  "note_review/history.rs:persist": [
    "insert into agent_note_review_receipts(request_id,conversation_id,proposal_id,input_sha256,result_json,before_json,after_json,formal_json) values(?1,?2,?3,?4,?5,?6,?7,?8)"
  ],
  "note_review/history.rs:source": [
    "select before_json,after_json,formal_json from agent_note_review_receipts where request_id=?1 and conversation_id=?2 and proposal_id=?3"
  ],
  "note_review/history.rs:restore": [
    "select generation,candidate_json from agent_note_patch_candidates where conversation_id=?1 and proposal_id=?2 order by page_id"
  ],
  "note_review/mod.rs:manual_pending": [
    "select exists(select 1 from agent_note_patch_candidates where page_id=?1 and state='pending' and json_extract(candidate_json,'$.manualEdited')=1)"
  ],
  "note_review/mod.rs:persist_group": [
    "update agent_note_patch_candidates set generation=?3,baseline_json=?4,candidate_json=?5,state='pending',persistence_version=?7 where conversation_id=?1 and page_id=?2 and proposal_id=?6"
  ],
  "note_review/navigation.rs:active_reviews": [
    "select candidate_json from agent_note_patch_candidates where page_id=?1 and state in ('pending','accepted')"
  ],
  "note_review/navigation.rs:synchronize_navigation": [
    "select conversation_id,proposal_id,candidate_json from agent_note_patch_candidates where page_id=?1 and state in ('pending','accepted')",
    "update agent_note_patch_candidates set candidate_json=?4,state='pending',persistence_version=2 where conversation_id=?1 and page_id=?2 and proposal_id=?3"
  ],
  "note_review/persistence.rs:synchronize_metadata": [
    "select conversation_id,proposal_id,candidate_json from agent_note_patch_candidates where page_id=?1 and persistence_version=2 and state in ('pending','accepted')",
    "update agent_note_patch_candidates set candidate_json=?4 where conversation_id=?1 and page_id=?2 and proposal_id=?3"
  ],
  "note_review/retain_current.rs:resolve_in": [
    "select generation,candidate_json from agent_note_patch_candidates where conversation_id=?1 and proposal_id=?2 and page_id=?3 and state in ('pending','accepted')",
    "update agent_note_patch_candidates set candidate_json=?4,state='accepted',persistence_version=2 where conversation_id=?1 and proposal_id=?2 and page_id=?3"
  ],
  "note_review/snapshots.rs:first_generation": [
    "select generation from agent_note_patch_snapshots where conversation_id=?1 and proposal_id=?2 order by generation limit 1"
  ],
  "note_review/snapshots.rs:record": [
    "insert into agent_note_patch_snapshots(conversation_id,proposal_id,generation,notes_json) values(?1,?2,?3,?4)"
  ],
  "note_review/snapshots.rs:read": [
    "select notes_json from agent_note_patch_snapshots where conversation_id=?1 and proposal_id=?2 and generation=?3",
    "select result_json from agent_note_patch_decisions where conversation_id=?1 and proposal_id=?2 and action='accept' order by rowid limit 1",
    "select exists(select 1 from agent_note_patch_decisions where conversation_id=?1 and proposal_id=?2 and action='undo' and coalesce(json_extract(result_json,'$.generation'),0)=?3)"
  ],
  "note_review/views.rs:page_review": [
    "create",
    "update"
  ],
  "registration.rs:registration_inner": [
    "select exists(select 1 from sqlite_master where type='table' and name='agent_text_tool_contracts')",
    "select exists(select 1 from sqlite_master where type='table' and name='agent_text_tool_contracts')",
    "insert into agent_text_tool_contracts(conversation_id,request_id,version) values(?1,?2,2) on conflict do nothing",
    "select version from agent_text_tool_contracts where conversation_id=?1 and request_id=?2"
  ],
  "structured.rs:authorize": [
    "select exists(select 1 from agent_conversations where id=?1 and archived=0)",
    "select exists(select 1 from agent_items where conversation_id=?1 and json_extract(payload_json,'$.payload.type')='turnFinished' and json_extract(payload_json,'$.payload.turnId')=?2)"
  ],
  "structured.rs:source_snapshot_with": [
    "select snapshot_json from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2 and path=?3"
  ],
  "structured/backend.rs:query": [
    "select results_json from agent_text_patch_calls where conversation_id=?1 and request_id=?2 and state='complete'",
    "select exists(select 1 from structured_resource_creations where request_id=?1 and creator_conversation_id=?2)",
    "create:{operation}"
  ],
  "structured/write.rs:prepare_write": [
    "create:{operation}",
    "select not exists(select 1 from structured_resource_creations where request_id=?1)",
    "create:{operation}"
  ]
} as const;
