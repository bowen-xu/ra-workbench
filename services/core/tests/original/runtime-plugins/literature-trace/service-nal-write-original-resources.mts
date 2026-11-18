/** Exact original canned host and SQL UTF8 literals; never executed in source transfer. */
export const RESOURCES = {
  "nal_annotation": {
    "host": "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nreply() {\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' \"$1\" > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\n}\nIFS= read -r line\ncase \"$line\" in *'\"kind\":\"shutdown\"'*) identity=${line%\\\"body\\\":*}; printf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"; exit 0 ;; esac\ncase \"$line\" in *'\"operation\":\"validateNalAnnotation\"'*) ;; *) exit 42 ;; esac\nreply '__VALIDATION__'\nif [ '__INVALID__' = no ]; then\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"prepareNalBootstrapProbes\"'*) ;; *) exit 42 ;; esac\nreply '__PROBES__'\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"prepareNalAnnotation\"'*) ;; *) exit 42 ;; esac\nreply '__PREPARATION__'\nfi\nIFS= read -r line || exit 0\ncase \"$line\" in *'\"kind\":\"shutdown\"'*) ;; *) exit 43 ;; esac\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"\n",
    "sql": [
      "insert into nal_statements(id,subject,predicate,origin) values(?1,?2,?3,'human')",
      "insert into nal_annotations(id,statement_id,note_page_id) values(?1,?2,?3)",
      "update nal_state set legacy_imported=0,relation_semantics_version=0,revision=0 where id=1",
      "select legacy_imported,relation_semantics_version,revision from nal_state where id=1",
      "select p.id,p.title,p.status,p.revision,b.id,b.block_type,b.props_json,b.content_json,b.plain_text from note_pages p join note_blocks b on b.page_id=p.id where p.id=?1 order by b.id",
      "select id,concept_id,statement_id,note_page_id from nal_annotations order by id"
    ],
    "testSql": [
      "select revision from note_pages where id=?1",
      "create temp trigger test_annotation_startup_pause before update of legacy_imported on nal_state begin select test_annotation_startup_barrier();end;"
    ]
  },
  "nal_mutation": {
    "host": "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nif [ '__STOP_BEFORE_PROBE__' = yes ]; then\n# This mode keeps the root alive before any Catalog request is polled. The\n# test's Core R0 latch determines shutdown order, rather than an EOF/sleep race.\nkill -STOP \"$$\"\nexit 44\nfi\nreply() {\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' \"$1\" > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\n}\nIFS= read -r line\ncase \"$line\" in *'\"kind\":\"shutdown\"'*) identity=${line%\\\"body\\\":*}; printf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"; exit 0 ;; esac\ncase \"$line\" in *'\"operation\":\"prepareNalBootstrapProbes\"'*) ;; *) exit 42 ;; esac\nreply '__PROBES__'\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"prepareNalMutation\"'*) ;; *) exit 42 ;; esac\nreply '__PREPARATION__'\nif [ '__WRONG__' = yes ]; then\n# Keep this fixture's owned root alive. This controls retirement evidence;\n# it does not replace the older EOF/PermissionDenied regression fixture.\nkill -STOP \"$$\"\nexit 44\nfi\nIFS= read -r line || exit 0\ncase \"$line\" in *'\"kind\":\"shutdown\"'*) ;; *) exit 43 ;; esac\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"\n",
    "sql": [
      "update nal_state set legacy_imported=0,relation_semantics_version=0,revision=0 where id=1",
      "select legacy_imported,relation_semantics_version,revision from nal_state where id=1",
      "select count(*) from {table}"
    ],
    "testSql": [
      "select revision from note_pages where id=?1",
      "create temp trigger test_mutation_startup_pause before update of legacy_imported on nal_state begin select test_mutation_startup_barrier();end;",
      "create temp trigger observe_mutation_final_revision before update of revision on nal_state when old.revision=2 and new.revision=3 begin select observe_mutation_final_revision();end;"
    ]
  }
} as const;
