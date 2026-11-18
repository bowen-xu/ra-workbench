/** Original DOI finite protocol host and exact SQL bytes, never executed during source transfer. */
export const HOST = "#!/bin/sh\nIFS= read -r line || exit 40\nprintf 'initialize\\n' >> '__OBS__/calls'\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\ncount=0\nwhile IFS= read -r line; do\nidentity=${line%\\\"body\\\":*}\ncase \"$line\" in\n*'\"kind\":\"shutdown\"'*)\nprintf 'shutdown\\n' >> '__OBS__/calls'\nprintf '%s\"body\":{\"kind\":\"shutdownComplete\"}}\\n' \"$identity\"\nexit 0 ;;\n*'\"operation\":\"doiPreview\"'*) ;;\n*) exit 41 ;;\nesac\ncount=$((count + 1))\nprintf 'candidate\\n' >> '__OBS__/calls'\nprintf '%s' \"$line\" > \"__OBS__/request-${count}.json\"\nhandle=${line#*\\\"relativeHandle\\\":\\\"}; handle=${handle%%\\\"*}\n/bin/cp \"$handle\" \"__OBS__/input-${count}.json\" || exit 42\nprintf e > '__OBS__/entered'\nIFS= read -r release < '__OBS__/release' || exit 43\npackage=${line#*\\\"packageKey\\\":\\\"}; package=${package%%\\\"*}\ninstance=${line#*\\\"instanceId\\\":\\\"}; instance=${instance%%\\\"*}\nrequest=${line#*\\\"requestId\\\":\\\"}; request=${request%%\\\"*}\nresult=catalog-result-${request}.json\n/bin/cp \"__OBS__/reply-${count}.json\" \"$result\" || exit 44\nbytes=$(/usr/bin/wc -c < \"$result\")\ndigest=$(/usr/bin/shasum -a 256 \"$result\"); digest=${digest%% *}\nprintf '%s\"body\":{\"kind\":\"catalogResult\",\"payload\":{\"relativeHandle\":\"%s\",\"byteSize\":%s,\"sha256\":\"%s\",\"packageKey\":\"%s\",\"instanceId\":\"%s\",\"requestId\":\"%s\"}}}\\n' \"$identity\" \"$result\" \"$bytes\" \"$digest\" \"$package\" \"$instance\" \"$request\"\nif [ '__STOP__' = yes ]; then\n# A wrong reply keeps only this fixture's owned root alive for retirement.\nkill -STOP \"$$\"\nexit 45\nfi\ndone\nexit 46\n";
export const SQL = {
  "fixture": [
    "insert into metadata_provenance(item_id,field_name,source_kind,confirmed_by_user,updated_at)\n             values('survivor','title','doi.org:csl-json',0,'2026');\n             create table synthetic_doi_calls(phase text not null);\n             create trigger synthetic_doi_candidate after insert on metadata_candidates\n             begin insert into synthetic_doi_calls values('candidate'); end;\n             create trigger synthetic_doi_queued after update of state on import_jobs\n             when new.state='queued'\n             begin insert into synthetic_doi_calls values('queued'); end;",
    "select (select count(*) from metadata_candidates),\n             (select count(*) from synthetic_doi_calls where phase='candidate'),\n             (select count(*) from synthetic_doi_calls where phase='queued')",
    "select revision from note_pages where id=?1"
  ],
  "tests": [
    "update metadata_provenance set source_kind='manual',confirmed_by_user=1\n         where item_id='survivor' and field_name='title'",
    "select confirmed_by_user from metadata_provenance\n         where item_id='survivor' and field_name='title'",
    "select item_id,source_kind,source_reference,draft_json,raw_payload\n         from metadata_candidates where id=?1 and import_result_id=?2",
    "select state from import_jobs where id=?1",
    "select state,input_label,raw_input from import_results where id=?1",
    "select (select count(*) from synthetic_doi_calls where phase='candidate'),\n         (select count(*) from synthetic_doi_calls where phase='queued')",
    "select count(*) from metadata_candidates"
  ]
} as const;
export const RESOURCE_NAMES = [
  "doi-preview-result-failed",
  "doi-preview-candidate-insert",
  "doi-preview-job-queued",
  "import-jobs-header",
  "import-jobs-results",
  "import-jobs-create-header",
  "import-jobs-insert-pending",
  "import-jobs-counts",
  "import-jobs-finish",
  "import-jobs-result",
  "import-jobs-list-ids",
  "import-jobs-cancel",
  "catalog-list-active-ids",
  "catalog-search-fts-ids",
  "catalog-search-year-ids",
  "catalog-item-main",
  "catalog-item-creators",
  "catalog-item-tags",
  "catalog-item-attachments",
  "catalog-item-project-ids",
  "catalog-item-metadata-sources"
] as const;
