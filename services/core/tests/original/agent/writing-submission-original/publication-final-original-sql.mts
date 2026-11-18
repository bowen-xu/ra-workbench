/** Exact original final publication test SQL bytes; no execution in source transfer. */
const resources = {
  "scenario": [
    "insert into writing_document_checkpoints(manuscript_id,relative_path,revision,checkpoint_json,updated_at) values(?1,'main.tex',1,?2,'now') on conflict(manuscript_id,relative_path) do update set revision=1,checkpoint_json=excluded.checkpoint_json"
  ],
  "commands": [],
  "deletion": [
    "insert into agent_deleted_workspace_gc(operation_id,conversation_id,turn_id,manuscript_id,lease_id) select ?1,conversation_id,turn_id,manuscript_id,lease_id from agent_execution_workspaces where conversation_id=?2",
    "delete from agent_deleted_workspace_gc where operation_id=?1",
    "select count(*) from agent_conversation_deletions where request_id=?1"
  ],
  "delivery": [
    "pragma foreign_keys=on;\n        create table delivery_proof_parent(id integer primary key);\n        create table delivery_proof_child(parent_id integer references delivery_proof_parent(id) deferrable initially deferred);",
    "insert into delivery_proof_child(parent_id) values(1)",
    "insert into writing_agent_delivery_proofs(delivery_id,conversation_id,request_id,turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,proof_json) values(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
    "insert into writing_agent_delivery_tool_calls(delivery_id,item_id,call_id) values(?1,?2,?3)",
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,?2,1,?3)",
    "select count(*) from writing_agent_delivery_results",
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,?2,1,?3)",
    "update agent_proposal_applications set status='applied'",
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,0,1,?2)",
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,1,1,?2)",
    "select count(*) from writing_agent_delivery_proofs",
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,2,1,?2)"
  ],
  "preflight": [],
  "restore": [
    "update agent_proposal_application_files set phase='dispatched' where relative_path='z.tex'",
    "update agent_proposal_application_files set phase='acknowledged' where relative_path='z.tex'",
    "create trigger fail_restore_phase before update of phase on agent_proposal_application_files when new.phase='restored' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_restore_phase;",
    "select sha256 from manuscript_files where relative_path='main.tex'"
  ],
  "checkpoint": [
    "create trigger fail_original_restore_ack before update of phase on agent_proposal_application_files when new.phase='restored' begin select raise(abort,'fixture failed confirmation'); end",
    "drop trigger fail_original_restore_ack",
    "insert into agent_editor_restorations(application_id,relative_path,restore_id,editor_session,expected_revision) values(?1,'main.tex',?2,?3,?4)"
  ],
  "terminal": [
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,0,1,?2)",
    "select count(*) from writing_agent_delivery_proofs",
    "create trigger fail_delivery_proof before insert on writing_agent_delivery_proofs begin select raise(abort,'synthetic failure'); end;",
    "select count(*) from writing_agent_delivery_proofs",
    "drop trigger fail_delivery_proof;",
    "select proof_json from writing_agent_delivery_proofs where delivery_id=?1",
    "update writing_agent_delivery_proofs set proof_json='{}'",
    "delete from writing_agent_delivery_proofs",
    "vacuum into ?1",
    "select proof_json from writing_agent_delivery_proofs where delivery_id=?1",
    "select proof_json from writing_agent_delivery_proofs where delivery_id=?1",
    "vacuum into ?1",
    "select checkpoint_json from writing_document_checkpoints"
  ],
  "rollback": [
    "create trigger fail_delete before delete on manuscript_files begin select raise(abort,'fixture'); end;",
    "drop trigger fail_delete;",
    "select count(*) from manuscript_files where relative_path in ('main.tex','old.bin','new.bin')"
  ],
  "saved": [
    "update manuscript_files set sha256=?1,byte_size=?2 where manuscript_id=?3 and relative_path='main.tex'"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original final publication SQL ${source}:${index}`); return value;}
