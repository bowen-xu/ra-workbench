// Original retained-result source selection occurs only after the caller checks identity/artifacts.
import {join} from 'node:path';
import type {AppStore} from '../../storage/index.mts';
import type {AgentCompileSynctex,AgentCompileSynctexQuery} from '../compile-synctex.mts';
import {AgentCompileSource} from '../../runtime-plugins/writing-projects/compile/workspace.mts';
import {LatexToolchainInfoSerde} from '@research-assistant/workbench-backend-sdk/writing-compile';
import {NativeHostError, NativeHostErrorSerde} from '../../runtime-plugins/native/diagnostics.mts';
import {prepareSynctexToolchain} from '../compile-result-commands.mts';
function nativeFailure(cause:unknown):never{if(!(cause instanceof NativeHostError))throw cause;let diagnostic:string;try{diagnostic=new TextDecoder().decode(NativeHostErrorSerde.encode(cause));}catch{throw new Error('synctex_unavailable');}throw new Error(diagnostic);}
export class Query implements AsyncDisposable{
 private disposed=false;
 private constructor(private readonly source:AgentCompileSynctex|AgentCompileSource,readonly kind:'static'|'runtime'){}
 static async select(store:AppStore,source:AgentCompileSynctex|null):Promise<Query>{if(source)return new Query(source,'static');const binding=store.nativeWritingContext();if(!binding)throw new Error('synctex_unavailable');try{return new Query(await AgentCompileSource.new(binding),'runtime');}catch(cause){nativeFailure(cause);}}
 async prepare(store:AppStore):Promise<readonly[string,string]>{if(this.kind==='static')return prepareSynctexToolchain(store,this.source as AgentCompileSynctex);try{const info=await(this.source as AgentCompileSource).detect(store);return [new TextDecoder().decode(LatexToolchainInfoSerde.encode(info)),join(store.writingCacheDirectory(),'toolchain-home')];}catch(cause){nativeFailure(cause);}}
 async [Symbol.asyncDispose]():Promise<void>{if(this.disposed)return;this.disposed=true;if(this.kind==='runtime')await(this.source as AgentCompileSource)[Symbol.asyncDispose]();}
 async forward(request:AgentCompileSynctexQuery,path:string,line:number,column:number){try{return await this.source.forward(request,path,line,column);}catch(cause){if(this.kind==='static')throw cause;nativeFailure(cause);}}
 async inverse(request:AgentCompileSynctexQuery,page:number,x:number,y:number){try{return await this.source.inverse(request,page,x,y);}catch(cause){if(this.kind==='static')throw cause;nativeFailure(cause);}}
}
