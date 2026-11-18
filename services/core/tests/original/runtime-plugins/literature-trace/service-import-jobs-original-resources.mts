/** Original finite shell and eight exact SQL literals, never executed during source transfer. */
export const HOST = "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r line\n__PREPARE__\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' '__OUTPUT__' > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\n__FINISH__\n";
export const PREPARE = "case \"$line\" in *'\"operation\":\"prepareBibtex\"'*) ;; *) exit 42 ;; esac\n: > prepare-seen\nwhile [ ! -f release-prepare ]; do /bin/sleep 0.01; done";
export const EXIT_PROJECT = "IFS= read -r line\ncase \"$line\" in *'\"operation\":\"projectImportJobs\"'*) exit 41 ;; *) exit 42 ;; esac";
export const SHUTDOWN = "IFS= read -r line || exit 43\ncase \"$line\" in *'\"kind\":\"shutdown\"'*) ;; *) exit 43 ;; esac\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"\n";
export const CANCEL_PREPARE = "case \"$line\" in *'\"operation\":\"projectImportJobs\"'*) ;; *) exit 42 ;; esac";
export const SQL = {
  "tests": [
    "select revision from note_pages where id=?1",
    "create temp trigger test_import_batch_pause before insert on bibliographic_items\n            when new.id='service-import-job-item' begin select test_import_batch_barrier(); end;",
    "insert into import_jobs\n                (id,source_kind,state,total_count,created_at,updated_at)\n                values(?1,'doi','running',1,'raw-created','raw-updated')",
    "select cancellation_requested from import_jobs where id=?1"
  ],
  "state": [
    "select id,state,source_kind,total_count,completed_count,\n        cancellation_requested,created_at,updated_at from import_jobs order by rowid",
    "select id,job_id,input_label,raw_input,state,item_id,error_message,\n        created_at,updated_at from import_results order by rowid",
    "select id,item_type,title,created_at,updated_at from bibliographic_items\n        where id='service-import-job-item'",
    "select count(*) from literature_search where item_id=?1"
  ]
} as const;
