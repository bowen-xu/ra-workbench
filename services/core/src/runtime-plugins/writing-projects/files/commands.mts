// Original core/runtime_plugins/writing_projects/files/commands.rs, Workbench c54f796.
import type {AppStore} from '../../../storage/app-store.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import type {NativePreviewService} from '../../native/index.mts';
import type {SaveFileRequest,ManuscriptFileContent,ManuscriptFile} from '@research-assistant/workbench-backend-sdk/writing-project';
import {operateFiles} from '../files.mts';
import {failure} from '../index.mts';
export async function saveRuntimeManuscriptFile(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,request:SaveFileRequest):Promise<ManuscriptFileContent>{const result=await operateFiles(store.clone(),service,catalog,key,request.manuscriptId,{kind:'Save',request});if(result.kind!=='Read')throw failure('plugin_host_response_mismatch','写作文件保存结果种类不匹配。',key);return result.file;}
export async function listRuntimeManuscriptFiles(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string):Promise<readonly ManuscriptFile[]>{const result=await operateFiles(store.clone(),service,catalog,key,id,{kind:'List'});if(result.kind!=='List')throw failure('plugin_host_response_mismatch','写作文件列表结果种类不匹配。',key);return result.files;}
export async function readRuntimeManuscriptFile(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string,path:string):Promise<ManuscriptFileContent>{const result=await operateFiles(store.clone(),service,catalog,key,id,{kind:'Read',relativePath:path});if(result.kind!=='Read')throw failure('plugin_host_response_mismatch','写作文件读取结果种类不匹配。',key);return result.file;}
