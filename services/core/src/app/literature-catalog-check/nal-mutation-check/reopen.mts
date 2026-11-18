// Original nal_mutation_check/reopen.rs: actual completed read after SQL/log reopen.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {AppStore} from '../../../storage/index.mts';
import type {LiteratureTraceService} from '../../../runtime-plugins/literature-trace/service.mts';
import {NalStateSerde} from '@research-assistant/workbench-backend-sdk/nal-state';
import {NalAnnotationSerde} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import {decodeJsonValue,encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {read} from '../nal-mutation-check.mts';
import * as fixture from '../nal-bootstrap-check/fixture.mts';
import * as readback from '../nal-bootstrap-check/readback.mts';
export async function run(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{
  const original=decodeJsonValue(await readFile(join(directory,'receipt.json'))) as Record<string,JsonValue>;
  if(original.status!=='passed-nal-mutation-native-core-only'||original.packageKey!==key||original.allSevenOriginalVariants!==true||original.explicitReadCleaned!==true)throw new Error('cold mutation reopen requires this exact successful, explicitly cleaned receipt');
  const expected=NalStateSerde.decode(encodeJsonValue(original.state!)),annotation=NalAnnotationSerde.decode(encodeJsonValue(original.annotation!)),note=original.noteId;
  if(typeof note!=='string')throw new Error('original synthetic Core note id missing');
  const before=await readback.snapshot(store);
  if(!rustEqual(before,original.sqlSnapshot)||!rustEqual(await fixture.note(store,note),original.noteDocument)||!rustEqual(await readback.metadata(store),original.metadata))throw new Error('fresh SQL/log reopen changed the frozen SQL metadata or Core Note before Native read');
  const state=await read(store,service,key),after=await readback.snapshot(store);
  if(!rustEqual(state,expected)||!rustEqual(state.annotations,[annotation])||!rustEqual(after,before)||!rustEqual(await fixture.note(store,note),original.noteDocument)||!rustEqual(await readback.metadata(store),original.metadata))throw new Error('cold Native read changed complete State, persistent annotation, metadata or original Core Note');
  return{state:decodeJsonValue(NalStateSerde.encode(state)),sqlSnapshot:after,annotation:decodeJsonValue(NalAnnotationSerde.encode(annotation)),noteId:note,noteDocument:original.noteDocument!,metadata:original.metadata!,sameCompleteState:true,sameCompleteSqlSnapshot:true,sameCoreNote:true,sameAnnotationIdentity:true,seededOrReplayed:false,originalReceipt:'receipt.json',coreOnly:true};
}
