/** Exact original transport/literature_tests.rs helpers and shell bytes. */
import fs from'node:fs/promises';import type{SnapshotInput}from'@research-assistant/workbench-backend-sdk/literature-trace-protocol';
export const INITIALIZE="IFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\n";
export const TIMEOUT_BODY="IFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"marker\":true}' \"$identity\" > seen-identity\nIFS= read -r another\n";
export const MALFORMED_READY_BODY="IFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"noteTraceDecision\",\"decision\":{\"status\":\"ready\",\"markSent\":{\"expectedRows\":0,\"onMismatch\":\"already_consumed\"}}}}\\n' \"$identity\"\nIFS= read -r another\n";
export const CATALOG_TIMEOUT_HOST=Buffer.from("#!/bin/sh\nIFS= read -r line\nidentity=${line%\\\"body\\\":*}\nprintf '%s\"body\":{\"kind\":\"initialized\",\"capability\":\"literature.note-trace-decision\",\"version\":1}}\\n' \"$identity\"\nIFS= read -r line\n: > seen-request\nIFS= read -r another\n");
export const script=(body:string):Uint8Array=>Buffer.from('#!/bin/sh\n'+INITIALIZE+body+'\n');
export const input=():SnapshotInput=>({query:'q',row:null});
export async function fsEntries(directory:string):Promise<number>{return(await fs.readdir(directory)).filter(name=>name.startsWith('note-trace-')).length;}
