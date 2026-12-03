/** Original workspace test SQL bytes; immutable original resources, no schema changes. */
const resources = {
  "input": [
    "update manuscripts set status='archived' where id=?1",
    "update manuscripts set status='active' where id=?1",
    "drop table manuscript_files",
    "update manuscripts set title='Changed after first read' where id=?1",
    "update manuscript_files set modified_at='refreshed' where manuscript_id=?1",
    "select count(*) from writing_agent_workspace_generations"
  ],
  "dynamic": [],
  "application": [],
  "compensation": [
    "create trigger synthetic_remove_ack before delete on manuscript_files\n         when old.relative_path='remove.tex' begin select raise(abort,'synthetic removal ACK failure'); end;",
    "drop trigger synthetic_remove_ack",
    "create trigger synthetic_compensation_ack before insert on manuscript_files\n         when new.relative_path='main.tex' begin select raise(abort,'synthetic compensation ACK failure'); end;",
    "drop trigger synthetic_compensation_ack"
  ],
  "compensation_editor": [],
  "compensation_pause": [],
  "disk": [
    "select file_kind,byte_size,sha256 from manuscript_files\n                     where manuscript_id=?1 and relative_path=?2",
    "select exists(select 1 from manuscript_files\n                 where manuscript_id=?1 and relative_path='remove.tex')",
    "create trigger synthetic_agent_index_ack before insert on manuscript_files when new.relative_path='main.tex' begin select raise(abort,'synthetic Agent index failure'); end;",
    "drop trigger synthetic_agent_index_ack"
  ],
  "editor": [],
  "restoration_pause": [],
  "terminal": [
    "update writing_document_checkpoints set checkpoint_json=?2 where manuscript_id=?1 and relative_path='main.tex'",
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,?2,1,?3)",
    "select (select count(*) from writing_agent_delivery_proofs)+(select count(*) from writing_agent_delivery_tool_calls)"
  ],
  "undo": [
    "create trigger synthetic_undo_index_ack before insert on manuscript_files\n         when new.relative_path='main.tex' begin select raise(abort,'synthetic undo index failure'); end;",
    "drop trigger synthetic_undo_index_ack"
  ],
  "undo_checkpoint": [
    "update writing_document_checkpoints set checkpoint_json=?2\n             where manuscript_id=?1 and relative_path='main.tex'",
    "select checkpoint_json from writing_document_checkpoints where manuscript_id=?1 and relative_path='main.tex'"
  ],
  "undo_restoration": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original workspace SQL ${source}:${index}`); return value;}
