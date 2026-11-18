// Original nal_annotation_check/reopen.rs: explicit Existing lookup, no replay/seed.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {AppStore} from '../../../storage/index.mts';
import type {LiteratureTraceService} from '../../../runtime-plugins/literature-trace/service.mts';
import {NalAnnotationSerde} from '@research-assistant/workbench-backend-sdk/nal-annotation';
import {decodeJsonValue,encodeJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {rustEqual} from '@research-assistant/workbench-backend-sdk/rust-values';
import {ensure,storedAnnotation} from '../nal-annotation-check.mts';
import * as fixture from '../nal-bootstrap-check/fixture.mts';
import * as readback from '../nal-bootstrap-check/readback.mts';
export async function run(store:AppStore,service:LiteratureTraceService,key:string,directory:string):Promise<Record<string,JsonValue>>{
  const original=decodeJsonValue(await readFile(join(directory,'receipt.json'))) as Record<string,JsonValue>;
  if(original.status!=='passed-nal-annotation-native-core-only'||original.packageKey!==key)throw new Error('cold annotation reopen requires this exact successful package receipt');
  const expected=NalAnnotationSerde.decode(encodeJsonValue(original.annotation!)),oldNote=original.oldNoteId;
  if(typeof oldNote!=='string')throw new Error('original synthetic Core note id missing');
  const before=await readback.snapshot(store);
  if(!rustEqual(before,original.sqlSnapshot)||!await storedAnnotation(store,expected)||!rustEqual(await fixture.note(store,oldNote),original.oldNoteDocument)||!rustEqual(await fixture.note(store,expected.notePageId),original.newNoteDocument)||!rustEqual(await readback.metadata(store),original.metadata))throw new Error('fresh SQL/log reopen changed annotation, documents or actual startup metadata/queue before Native call');
  const lookupTitle='Synthetic cold-open explicit Existing lookup',actual=await ensure(store,service,key,{targetKind:expected.targetKind,targetId:expected.targetId,title:lookupTitle}),after=await readback.snapshot(store);
  if(!rustEqual(actual,expected)||!await storedAnnotation(store,actual)||!rustEqual(after,before)||!rustEqual(await fixture.note(store,oldNote),original.oldNoteDocument)||!rustEqual(await fixture.note(store,actual.notePageId),original.newNoteDocument)||!rustEqual(await readback.metadata(store),original.metadata))throw new Error('cold Existing lookup changed original annotation identity, Core notes or complete persistent metadata');
  return{annotation:decodeJsonValue(NalAnnotationSerde.encode(actual)),sqlSnapshot:after,metadata:original.metadata!,oldNoteId:oldNote,oldNoteDocument:original.oldNoteDocument!,newNoteDocument:original.newNoteDocument!,sameCompleteSqlSnapshot:true,sameCoreNotes:true,sameAnnotationIdentity:true,explicitExistingCall:true,lookupTitle,seededOrReplayed:false,originalReceipt:'receipt.json',coreOnly:true};
}
