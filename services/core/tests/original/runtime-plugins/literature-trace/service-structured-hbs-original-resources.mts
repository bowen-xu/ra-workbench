/** Exact original HBS finite host and source SQL strings. */
export const HOST = "#!/bin/sh\nIFS= read -r line\nprintf 'initialize\\n' >> '__LOG__'\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nnumber=0\nwhile IFS= read -r line; do\n identity=${line%\\\"body\\\":*}\n case \"$line\" in\n  *'\"kind\":\"shutdown\"'*) printf 'shutdown\\n' >> '__LOG__'; printf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"; exit 0;;\n  *'\"operation\":\"validateStructured\"'*|*'\"operation\":\"selectUnreviewedFields\"'*|*'\"operation\":\"validateEditableTemplate\"'*) ;;\n  *) exit 43;;\n esac\n printf 'call %s\\n' \"$number\" >> '__LOG__'\n package=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\n instance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\n request=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\n result=catalog-result-${request}.json\n case \"$number\" in\n __OUTPUTS__\n *) exit 44;;\n esac\n number=$((number+1))\n bytes=$(/usr/bin/wc -c < \"$result\")\n digest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\n printf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\ndone\n";
export const SQL = {
  "tests.rs": [
    "select checkpoint_json from hbs_preservations where resource_id=?1",
    "select count(*) from hbs_preservations where resource_id=?1",
    "insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at) values(x'00','paper',?1,1,'now')"
  ],
  "tests/fixture.rs": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Synthetic HBS service','now','now')"
  ],
  "tests/write_flow.rs": [
    "select count(*) from structured_resource_operations where request_id=?1",
    "select count(*) from structured_resource_receipts where request_id=?1"
  ],
  "tests/review_flow.rs": [
    "select count(*) from structured_resource_receipts where request_id=?1"
  ],
  "tests/lifecycle.rs": [
    "select count(*) from hbs_commit_receipts where request_id='core-hbs-cancel:1'",
    "select count(*) from hbs_commit_receipts where request_id='core-hbs-cancel:1'"
  ],
  "tests/reentry.rs": [
    "begin"
  ]
} as const;
