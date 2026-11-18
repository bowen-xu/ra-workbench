/** Exact original finite shell and SQL literal bytes; source transfer never executes them. */
export const BOOTSTRAP_HOST = "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nreply() {\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' \"$1\" > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\n}\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"prepareNalBootstrapProbes\"'*) ;; *) exit 42 ;; esac\nreply '__PROBES__'\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"prepareNalBootstrap\"'*) ;; *) exit 42 ;; esac\nreply '__PLAN__'\nIFS= read -r ignored\n";
export const QUERY_HOST = "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"__OPERATION__\"'*) ;; *) exit 42 ;; esac\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' '__OUTPUT__' > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\nIFS= read -r ignored\n";
export const SQL = {
  "bootstrap": [
    "update nal_state set revision=0 where id=1",
    "select legacy_imported,relation_semantics_version,revision from nal_state where id=1"
  ],
  "bootstrapTest": [
    "create temp trigger test_bootstrap_flag_pause before update of legacy_imported on nal_state begin select test_bootstrap_flag_barrier();end;"
  ],
  "query": [
    "select revision,definitions,cache,legacy_imported from nal_query_collections where id=1"
  ],
  "queryTest": [
    "create temp trigger test_nal_query_save_pause before update on nal_query_collections begin select test_nal_query_save_barrier();end;",
    "select count(*) from nal_query_collections"
  ]
} as const;
