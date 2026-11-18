// Original core/runtime_plugins/writing_projects/compile/export.rs, Workbench c54f796.
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {AppStore} from '../../../storage/app-store.mts';
import {WritingError} from '../../../agent/writing-error.mts';
import * as transfer from '../../../writing-transfer-files.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import {NativeProfile,type NativePreviewService,NativeHostError} from '../../native/index.mts';
import {accept} from '../../native/package.mts';
import {Binding} from '../context.mts';
import {dataFailure,failure} from '../index.mts';
import type {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {ProjectReadResources} from '../resources.mts';
import {rejectionCode,rejectionMessage} from '@research-assistant/workbench-backend-sdk/writing-project/operations';
import {task} from './read.mts';
import * as repository from './repository.mts';
export function exportPdf(store:AppStore,binding:Binding,manuscriptId:string,destination:string,renameOnConflict:boolean){return task(store,binding,async(store,domain,sql)=>{const package_=accept(domain.binding.catalog,domain.binding.packageKey,NativeProfile.WritingProjects);let projects;try{projects=await ProjectReadResources.load(domain.binding.catalog,package_);}catch(cause){const error=cause as {code:string;message:string};throw failure(error.code,error.message,domain.binding.packageKey);}let nativeError:NativeHostError|null=null;try{return await transfer.exportNumbered(destination,renameOnConflict,async destination=>{let target;{await using content=await store.contentRead();target=await transfer.validatedDestination(destination,'pdf');await transfer.rejectManagedDestination(store,target);}let rows;try{{await using db=await store.connection();try{rows=await projects.get(db.raw,manuscriptId);}catch(cause){throw dataFailure(cause as PluginDataError);}}const decision=await domain.decide({kind:'getProject',manuscriptId,rows});if(decision.kind==='rejected')throw domain.error(new WritingError('Process',rejectionMessage(decision.reason)));if(decision.kind!=='project'||decision.manuscript.id!==manuscriptId)throw domain.mismatch();}catch(cause){nativeError=cause as NativeHostError;throw new WritingError('Process','稿件读取未完成');}await using content=await store.contentRead();let source;{await using db=await store.connection();try{await projects.recheck(db.raw,manuscriptId,rows);}catch(cause){nativeError=dataFailure(cause as PluginDataError);throw new WritingError('Process','稿件读取结果已变化');}const run=await repository.latestPdfRun(sql,db.raw,manuscriptId);if(run===null)throw new WritingError('CompileRunNotFound');source=join(store.contentDirectory(),await repository.pdfObjectPath(sql,db.raw,run.id));}const bytes=await readFile(source);return transfer.exportPdfBytes(target,bytes);});}catch(cause){throw nativeError??domain.error(cause as WritingError);}});}
export function exportRuntimeManuscriptPdf(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,manuscriptId:string,destinationPath:string,renameOnConflict:boolean|null){return exportPdf(store.clone(),new Binding(service,catalog,key),manuscriptId.trim(),destinationPath.trim(),renameOnConflict??false);}
