/** Complete original finite host and all twelve fixture SQL literals; source-only, not executed. */
export const HOST = "#!/bin/sh\nIFS= read -r line\nprintf 'initialize\\n' >> '__LOG__'\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nnumber=0\nwhile IFS= read -r line; do\n identity=${line%\\\"body\\\":*}\n case \"$line\" in\n  *'\"kind\":\"shutdown\"'*) printf 'shutdown\\n' >> '__LOG__'; printf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"; exit 0;;\n  *'\"operation\":\"decideDerivedView\"'*) ;;\n  *'\"operation\":\"validateEvidenceWrite\"'*) ;;\n  *'\"operation\":\"validateEvidenceMatrix\"'*) ;;\n  *'\"operation\":\"projectContextMetadata\"'*) ;;\n  *'\"operation\":\"projectAnalysisHistory\"'*) ;;\n  *'\"operation\":\"decideAnalysisWorkflow\"'*) ;;\n  *'\"operation\":\"prepareBrowserCapture\"'*) ;;\n  *'\"operation\":\"projectReadingHistory\"'*) ;;\n  *'\"operation\":\"preparePaperContext\"'*) ;;\n  *'\"operation\":\"preparePaperConfirmation\"'*) ;;\n\n\n  *'\"operation\":\"prepareConceptRetrieval\"'*) ;;\n  *) exit 43;;\n esac\n request=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\n printf 'request %s\\n' \"$request\" >> '__LOG__'\n printf 'call %s\\n' \"$number\" >> '__LOG__'\n __GATE__\n __TRANSPORT__\n package=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\n instance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\n result=catalog-result-${request}.json\n case \"$number\" in\n __OUTPUTS__\n *) exit 44;;\n esac\n number=$((number+1))\n bytes=$(/usr/bin/wc -c < \"$result\")\n digest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\n printf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\ndone\n";
export const SQL = {
  "data": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','Metadata Ω','now','now')",
    "insert into creators(id,family_name,given_name,literal_name) values('creator','Family','Given','')",
    "insert into item_creators(item_id,creator_id,role,position) values(?1,'creator','author',0)",
    "insert into identifiers(id,item_id,kind,display_value,normalized_value) values('identifier',?1,'url','https://example.invalid/Ω','https://example.invalid/Ω')",
    "update reading_note_sources set paper_id_snapshot=?2 where page_id=?1",
    "update structured_resources set content_json=?1,baseline_json=?1 where id=?2",
    "insert into agent_conversations(id,title) values(?1,'Metadata tool fixture')",
    "update reading_note_sources set paper_id_snapshot='paper' where page_id=?1",
    "update note_blocks set content_json=?1,plain_text=?2 where page_id=?3",
    "insert into note_blocks(id,scope_kind,page_id,position,block_type,content_json,plain_text,created_at,updated_at) values(?1,'page',?2,?3,'paragraph',?4,?5,'now','now')"
  ],
  "fixture": [
    "update note_blocks set content_json=?1,plain_text=?2 where page_id=?3",
    "select count(*) from agent_text_read_scopes where conversation_id=?1 and scope_request_id=?2"
  ]
} as const;
