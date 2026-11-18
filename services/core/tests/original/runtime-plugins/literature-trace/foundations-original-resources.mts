/** Exact original SQL and shell fixture bytes; generated statically, never executed during source transfer. */
export const dataSql = [
  "update concept_retrieval_traces set status='sent',sent_at='now' where id=?1",
  "update concept_retrieval_traces set expires_at=?2 where id=?1",
  "delete from concept_retrieval_traces where id=?1",
  "delete from concept_retrieval_traces where id=?1",
  "create trigger simulate_core_failure before insert on note_pages\n         begin select raise(abort,'private-core-insert-cause'); end;",
  "select count(*) from note_pages",
  "create trigger simulate_expire_failure before update of status on concept_retrieval_traces\n         when new.status='expired' begin select raise(abort,'private-expire-cause'); end;",
  "create trigger ignore_expire before update of status on concept_retrieval_traces\n                 when new.status='expired' begin select raise(ignore); end;",
  "create trigger mark_would_fail before update of status on concept_retrieval_traces\n         when new.status='sent' begin select raise(abort,'mark-must-not-run'); end;",
  "create trigger ignore_mark before update of status on concept_retrieval_traces\n         when new.status='sent' begin select raise(ignore); end;"
] as const;
export const dataFixtureSql = [
  "insert into concept_retrieval_traces\n             (id,paper_id,query_sha256,status,config_json,context_text,context_sha256,\n              seed_count,edge_count,source_count,external_paper_count,created_at,expires_at)\n             values(?1,null,?2,'previewed','{}',?3,?4,0,0,0,0,'now',?5)",
  "select status from concept_retrieval_traces where id=?1"
] as const;
export const catalogHostSql = [
  "insert into bibliographic_items(id,item_type,title,created_at,updated_at)\n         values('requested-source-only-id','journalArticle','Synthetic source','now','now')",
  "select count(*) from bibliographic_items"
] as const;
export const saveSql = [
  "select count(*) from bibliographic_items",
  "select id,title from bibliographic_items",
  "select count(*) from bibliographic_items",
  "select count(*) from creators",
  "select count(*) from literature_search",
  "create temp trigger test_catalog_save_pause before insert on bibliographic_items\n            begin select test_catalog_save_barrier(); end;",
  "select id,title from bibliographic_items",
  "select count(*) from bibliographic_items",
  "select count(*) from creators"
] as const;
export const service_INITIALIZE = "IFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\n";
export const service_READ = "IFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"marker\":true}' \"$identity\" > seen-identity\n";
export const service_READY = "printf '%s\"body\":{\"kind\":\"noteTraceDecision\",\"decision\":{\"status\":\"ready\",\"markSent\":{\"expectedRows\":1,\"onMismatch\":\"already_consumed\"}}}}\\n' \"$identity\"\n";
export const service_REJECT = "printf '%s\"body\":{\"kind\":\"noteTraceDecision\",\"decision\":{\"status\":\"rejected\",\"reason\":\"expired\"}}}\\n' \"$identity\"\n";
export const service_SHUTDOWN = "IFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"\n";
export const catalogHost_WRONG_DTO_HOST = "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' '__OUTPUT__' > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\nIFS= read -r ignored\n";
export const save_HOST = "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"prepareSave\"'*) ;; *) exit 42 ;; esac\n: > prepare-seen\nwhile [ ! -f release-prepare ]; do /bin/sleep 0.01; done\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' '__OUTPUT__' > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"project\"'*) exit 41 ;; *) exit 42 ;; esac\n";
