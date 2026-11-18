/** Exact original Trace attachment/concept lifecycle SQL and HOST text; not executed. */
export const SQL = {
  "attachments": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at)\n            values('paper','document','Synthetic paper','before','before');"
  ],
  "concepts": [
    "select json_array(id,text,normalized_text,language,provenance_kind,revision,created_at,updated_at) from terms order by id",
    "select json_array(id,label,explanation,disambiguation,domain,tradition,period,provenance_kind,revision,created_at,updated_at,deleted_at) from concepts order by id",
    "select json_array(concept_id,term_id,relation_kind,created_at) from concept_terms order by concept_id,term_id",
    "select json_array(id,object_kind,object_id,revision,snapshot_json,editor_kind,change_reason,created_at) from research_object_revisions order by id",
    "select json_array(id,subject_id,subject_revision,language,render_version,rendered_text,input_sha256,created_at) from semantic_representations order by id",
    "select json_array(id,representation_id,embedding_space_id,index_generation_id,lance_row_id,status) from embedding_records order by id",
    "select json_array(id,embedding_record_id,attempt,status,idempotency_key) from embedding_outbox_jobs order by id"
  ]
} as const;
export const HOST = "#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r line\ncase \"$line\" in *'\"operation\":\"prepareResearchConcept\"'*) ;; *) exit 42 ;; esac\nidentity=${line%\\\"body\\\":*}\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\nprintf '%s' '__PREPARATION__' > \"$result\"\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\nIFS= read -r line\ncase \"$line\" in *'\"kind\":\"shutdown\"'*) ;; *) exit 43 ;; esac\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"\n";
export const PDF = Buffer.from("%PDF-1.7\nSynthetic concurrent attachment\n");
