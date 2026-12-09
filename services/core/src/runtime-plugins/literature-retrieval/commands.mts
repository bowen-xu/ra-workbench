import {StorageError} from '../../storage/error.mts';
// Original retrieval IPC names and explicitly assembled static/Native source selection.
import {validateTraceId,type ConceptRetrievalPreview,type ConceptRetrievalPreviewDraft} from '@research-assistant/workbench-backend-sdk/concept-retrieval';
import {rustTrim} from '@research-assistant/workbench-backend-sdk/rust-values';
import type {AppStore} from '../../storage/index.mts';
import type {EmbeddingAccess} from '../../ai/embedding.mts';
import {ConceptRetrievalError} from '../../ai/knowledge-contracts.mts';
import {OwnedTask} from '../native/owned-task.mts';
import {ConceptRetrievalManager} from './manager.mts';
import * as failure from './failure.mts';
async function owned<T>(run:()=>Promise<T>,unsettled:()=>unknown):Promise<T>{const task=new OwnedTask(async()=>{try{return{Ok:await run()} as const;}catch(cause){if(cause!==null&&typeof cause==='object'&&'code'in cause)return{Err:cause} as const;throw cause;}});let result;try{result=await task.take();}catch{throw unsettled();}if('Err'in result)throw result.Err;return result.Ok;}
export function previewConceptRetrieval(store:AppStore,embedding:EmbeddingAccess,manager:ConceptRetrievalManager,draft:ConceptRetrievalPreviewDraft){return previewSelected(store,embedding,manager,draft);}
export async function previewSelected(store:AppStore,embedding:EmbeddingAccess,manager:ConceptRetrievalManager,draft:ConceptRetrievalPreviewDraft):Promise<ConceptRetrievalPreview>{const client=draft.clientRequestId;let registration;try{registration=manager.registerOwned(client);}catch(cause){throw failure.original(cause);}const signal=registration.signal();return owned(async()=>{try{const binding=store.nativeNoteTrace();if(binding!==null)return await binding.service.previewConceptRetrieval(store,binding.packageKey,embedding,draft,signal);const source=store.retrievalPreviewSource();if(source===null)throw failure.original(new ConceptRetrievalError('WorkerUnavailable'));try{return await source.preview(store,embedding,draft,signal);}catch(cause){throw failure.original(cause);}}finally{registration[Symbol.dispose]();}},()=>new failure.Error('Unsettled').intoWire(client,null,'execution','unknown'));}
export async function cancelConceptRetrievalPreview(manager:ConceptRetrievalManager,clientRequestId:string){try{return await manager.cancel(clientRequestId);}catch(cause){throw failure.original(cause);}}
