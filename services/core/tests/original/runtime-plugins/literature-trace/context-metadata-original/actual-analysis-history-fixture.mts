/** All original analysis_history.rs helpers: exact synthetic rows and original history projection. */
import type {HistoryRequestV1} from '@research-assistant/workbench-backend-sdk/analysis-history';
import {acceptAnalysisHistory} from '../../../../../src/runtime-plugins/native/package.mts';
import {HistoryResources} from '../../../../../src/runtime-plugins/literature-analysis/resources.mts';
import {capture} from '../../../../../src/runtime-plugins/literature-analysis/capture.mts';
import {readSelected} from '../../../../../src/runtime-plugins/literature-analysis/commands.mts';
import type {PaperAnalysisWorkflowManager} from '../../../../../src/runtime-plugins/literature-analysis/manager.mts';
import * as protocol from './protocol.mts';import {Fixture,withDb,rowValues} from './actual-matrix-fixture.mts';import {json} from './actual-analysis-template-fixture.mts';
export function seed(f:Fixture){return withDb(f.store,async db=>{const provider=(await rowValues(db,'select provider_id from ai_provider_settings order by provider_id limit 1'))[0];await db.run("insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at) values('history-snapshot','paper',?1,1,'old')",['e'.repeat(64)]);
  for(const[id,created,status]of[['history-old','old','failed'],['history-a','same','overview_ready'],['history-b','same','partial'],['history-superseded','zz','superseded']])await db.run("insert into paper_analysis_workflows(id,paper_id,context_snapshot_id,status,provider_id,model_id,prompt_set_version,revision,created_at,updated_at) values(?1,'paper','history-snapshot',?2,?3,'historical-model','v1',3,?4,'now')",[id,status,provider,created]);
  for(const[id,ordinal,kind]of[['history-turn-1',1,'paper_concept_map'],['history-turn-0',0,'paper_overview']])await db.run("insert into paper_analysis_turns(id,workflow_id,ordinal,turn_kind,status,created_at,finished_at) values(?1,'history-b',?2,?3,'interrupted','old','now')",[id,ordinal,kind]);
  for(const[id,attempt,status]of[['history-attempt-2',2,'interrupted'],['history-attempt-1',1,'failed']])await db.run("insert into paper_analysis_turn_attempts(id,turn_id,attempt,status,normalized_messages_json,provider_id,model_id,error_code,error_message,created_at,finished_at) values(?1,'history-turn-0',?2,?3,?4,?5,'historical-model','old_failure','Safe historical cause','old','now')",[id,attempt,status,json([{kind:'task_prompt',content:'Historical Ω\nsource'}]),provider]);
});}
export const latest=():HistoryRequestV1=>({kind:'latest',paperId:'paper'});
export async function expectedLatest(f:Fixture){const catalog=f.service.catalog,package_=await acceptAnalysisHistory(catalog,f.key),resources=await HistoryResources.load(catalog,package_),request=latest(),workflow=await withDb(f.store,db=>capture(db,request,resources.statements())),result=await protocol.history({request,workflow});if('Err'in result)throw new Error(`unexpected history rejection: ${result.Err}`);return result.Ok;}
export function read(f:Fixture,manager:PaperAnalysisWorkflowManager,request:HistoryRequestV1){return readSelected(f.store.clone(),manager.clone(),request);}
