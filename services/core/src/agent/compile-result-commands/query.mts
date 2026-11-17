// Original retained-result source selection occurs only after the caller checks identity/artifacts.
import {join} from 'node:path';
import type {AppStore} from '../../storage/index.mts';
import type {AgentCompileSynctex,AgentCompileSynctexQuery} from '../compile-synctex.mts';
import {AgentCompileSource} from '../../runtime-plugins/writing-projects/compile/workspace.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {prepareSynctexToolchain} from '../compile-result-commands.mts';
function nativeFailure(cause:unknown):never{try{throw new Error(new TextDecoder().decode(encodeJsonValue((cause as {toJSON():unknown}).toJSON())));}catch(error){if(error instanceof Error&&error!==cause&&error.message.startsWith('{'))throw error;throw new Error('synctex_unavailable');}}
export class Query{
 private constructor(private readonly source:AgentCompileSynctex|AgentCompileSource,readonly kind:'static'|'runtime'){}
 static select(store:AppStore,source:AgentCompileSynctex|null){if(source)return new Query(source,'static');const binding=store.nativeWritingContext();if(!binding)throw new Error('synctex_unavailable');try{return new Query(new AgentCompileSource(binding),'runtime');}catch(cause){nativeFailure(cause);}}
 async prepare(store:AppStore):Promise<readonly[string,string]>{if(this.kind==='static')return prepareSynctexToolchain(store,this.source as AgentCompileSynctex);try{const info=await(this.source as AgentCompileSource).detect(store);return [new TextDecoder().decode(encodeJsonValue(info)),join(store.writingCacheDirectory(),'toolchain-home')];}catch(cause){nativeFailure(cause);}}
 async forward(request:AgentCompileSynctexQuery,path:string,line:number,column:number){try{return await this.source.forward(request,path,line,column);}catch(cause){if(this.kind==='static')throw cause;nativeFailure(cause);}}
 async inverse(request:AgentCompileSynctexQuery,page:number,x:number,y:number){try{return await this.source.inverse(request,page,x,y);}catch(cause){if(this.kind==='static')throw cause;nativeFailure(cause);}}
}
