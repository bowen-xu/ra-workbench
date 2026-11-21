import type {MutableDto} from '../../../serde-value.mts';
/** Complete original analysis_overview.rs seeded_task/suggestion_task/stable_preview. */
import {join} from 'node:path';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {OverviewTaskInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/overview-task';
import {JsonCredentialStore} from '../../../../../src/ai/credential.mts';
import type {AiTaskPreview} from '../../../../../src/ai/generation-support.mts';
import {AiTaskPreviewSerde} from '../../../../../src/ai/model.wire.mts';
import {seed} from './actual-paper-preparation-fixture.mts';import {adopted} from './actual-analysis-template-fixture.mts';
import * as protocol from './protocol.mts';import {Fixture,withDb,object,array} from './actual-matrix-fixture.mts';
export function stablePreview(preview:AiTaskPreview){const value=object(decodeJsonValue(AiTaskPreviewSerde.encode(preview)));for(const scope of array(value.scopeItems)){delete object(scope).id;delete object(scope).createdAt;}return value;}
export async function seededTask(f:Fixture){await seed(f);const reference=await adopted(f.store),credentials=JsonCredentialStore.fromPath(join(f._data.path,'synthetic-empty-credentials.json'));await withDb(f.store,async db=>{await db.run("insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values('deepseek',1,'https://api.deepseek.com',60000,'now') on conflict(provider_id) do update set enabled=1");await db.run("insert into full_text_index_jobs(attachment_id,state,page_count,updated_at) values('selected','completed',1,'index-v1') on conflict(attachment_id) do update set state='completed',page_count=1,updated_at='index-v1'");await db.run("insert into attachment_page_texts(attachment_id,page_index,page_text,indexed_at) values('selected',0,'Research question. Methods. Results. Synthetic page Ω','index-v1')");});const input:MutableDto<OverviewTaskInputV1>={paperId:'paper',attachmentIds:['selected'],selectionRevision:0n,template:reference,modelSelection:{providerId:'deepseek',modelId:'synthetic-text-model',reasoningEffort:null}};return[credentials,input]as const;}
export async function suggestionTask(f:Fixture,kind:string){const[credentials,input]=await seededTask(f),draft=await protocol.overviewTask(input);draft.taskKind='paper_suggestions';draft.paperTemplateRef=null;draft.overviewProfileSelectionRevision=null;draft.suggestionCandidateKind=kind;draft.userGoal='Synthetic suggestions Ω';return[credentials,draft]as const;}
