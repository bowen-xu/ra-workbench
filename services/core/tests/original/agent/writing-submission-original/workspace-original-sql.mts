/** Exact original workspace/review/consent/discard test SQL bytes. */
const resources = {
  "workspace": [],
  "commands": [],
  "consent": [
    "select state from agent_execution_workspaces where conversation_id=?1 and request_id=?2",
    "pragma foreign_keys=on;\n        create table test_cancel_parent(id integer primary key);\n        create table test_cancel_child(parent_id integer references test_cancel_parent(id) deferrable initially deferred);\n        create trigger test_cancel_commit after update on agent_execution_workspaces begin insert into test_cancel_child(parent_id) values (1); end;",
    "pragma foreign_keys=on;\n            create table test_consent_parent(id integer primary key);\n            create table test_consent_child(parent_id integer references test_consent_parent(id) deferrable initially deferred);\n            create trigger test_consent_commit after update on agent_execution_workspaces begin insert into test_consent_child(parent_id) values (1); end;"
  ],
  "review": [
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,0,1,?2)",
    "delete from agent_conversation_bindings"
  ],
  "review_commands": [],
  "owned_review": [
    "update agent_conversations set archived=1 where id=?1",
    "update agent_conversations set archived=0 where id=?1"
  ],
  "queue_recovery": [
    "delete from agent_conversation_bindings where conversation_id=?1"
  ],
  "successor": [
    "select count(*) from writing_agent_workspace_generations where request_id=?1"
  ],
  "checkpoint": [
    "insert into reads(manuscript,path) values(?1,?2)",
    "create table reads(manuscript text,path text)",
    "select manuscript,path from reads",
    "create table reads(manuscript text,path text)",
    "select manuscript,path from reads"
  ],
  "discard": [
    "update agent_conversations set archived=1; delete from agent_conversation_bindings;",
    "delete from agent_conversations",
    "create trigger fail_release before delete on agent_execution_workspaces begin select raise(abort,'fixture'); end;",
    "drop trigger fail_release;"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original workspace SQL ${source}:${index}`); return value;}
