// Original child_creation/tests.rs real file-backed SQL/journal fixture.
import {randomUUID} from 'node:crypto';import {join} from 'node:path';
import Sqlite from 'better-sqlite3';
import {Database} from '../../../../src/data-interface/index.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {CreationIntent,CreationIntentSerde,intent,Host,type CreationFailure} from '../../../../src/agent/child-creation.mts';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RunError,ToolOutcomeDiagnostic} from '@research-assistant/agent-core/runner';
import type {CatalogDataFailure,CreateBoundConversation} from '@research-assistant/agent-core/conversation';
import {isDeepStrictEqual} from 'node:util';
export {temporary} from '../process-original/fixture.mts';
export const RESOURCE=' note ';
export const command=(host:Host)=>intent('00000000-0000-0000-0000-000000000029',{kind:'note',resourceId:RESOURCE},host);
export function open(root:string){const sql=new Sqlite(join(root,'child-creation.sqlite3'));migrate(sql);
  sql.prepare("insert into note_pages(id,title,created_at,updated_at) values(?,'Synthetic note','now','now') on conflict do nothing").run(RESOURCE);return Database.open(sql,join(root,'data-log'));}
export function restoredIntent(value:Record<string,JsonValue>){const saved=readShape(CreationIntentSerde.shape,value.creation) as CreationIntent;return{operation_id:saved.operationId,id:saved.id,binding:saved.binding};}
// The original helper is cfg(test) in child_creation.rs, not an added production API.
export function unknownToolError(failure:CreationFailure,expected:CreateBoundConversation,parent:string,turn:string,context:string):RunError|null{
  if(failure.reason.kind!=='Data')return null;const data=failure.reason.original as CatalogDataFailure;
  if(!['Unknown','Partial','ExternalUnknown','RecoveryRequired'].includes(data.kind))return null;
  if(!isDeepStrictEqual(failure.creation,CreationIntent.from(expected))||data.diagnostic.operationId!==expected.operation_id)return new RunError('ToolOutcomeUnknown');
  const detail={code:'CHILD_CREATION_UNCONFIRMED',phase:data.diagnostic.phase,safeCause:data.diagnostic.safeCause,conversationId:parent,turnId:turn,contextSnapshotId:context,requestId:expected.operation_id,resultId:expected.id,sqliteCode:data.diagnostic.sqliteCode,sqliteExtendedCode:data.diagnostic.sqliteExtendedCode};
  try{return new RunError('ToolOutcomeUnknownDiagnostic',ToolOutcomeDiagnostic.tryFromValue(detail));}catch{return new RunError('ToolOutcomeUnknown');}
}
