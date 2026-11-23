// Original compiler selection freezes the same static source or selected Native package.
import {RunError} from '@research-assistant/agent-core/runner';
import type {AppStore} from '../../../../storage/index.mts';
import type {CompileDiagnostic,LatexToolchainInfo,LatexWorkspaceCompileRequest} from '../../../writing-compile-contracts.mts';
import type {WritingWorkspaceCompileSource} from '../../../workspace-compile.mts';
import {AgentCompileSource} from '../../../../runtime-plugins/writing-projects/compile/workspace.mts';
import {NativeHostErrorSerde} from '../../../../runtime-plugins/native/diagnostics.mts';
import {detectToolchain,type CompileWorkspaceTools} from '../compile-workspace.mts';
export class PreparedDiagnostics{constructor(private readonly value:readonly CompileDiagnostic[]|((raw:string)=>readonly CompileDiagnostic[])){}resolve(raw:string){return typeof this.value==='function'?this.value(raw):this.value;}}
function nativeFailure(error:unknown){try{return new RunError('ToolRejectionDiagnostic',Buffer.from(NativeHostErrorSerde.encode(error)).toString());}catch{return new RunError('EventSink');}}
export class Compiler{
 private constructor(readonly source:{kind:'Static';value:WritingWorkspaceCompileSource}|{kind:'Runtime';value:AgentCompileSource}){}
 static async select(owner:CompileWorkspaceTools){if(owner.compilerSource!==null)return new Compiler({kind:'Static',value:owner.compilerSource});if(owner.nativeCompiler===null)throw new RunError('ToolUnavailable');try{return new Compiler({kind:'Runtime',value:await AgentCompileSource.new(owner.nativeCompiler)});}catch(cause){throw nativeFailure(cause);}}
 async detect(store:AppStore):Promise<LatexToolchainInfo>{if(this.source.kind==='Static')return detectToolchain(store,this.source.value);try{return await this.source.value.detect(store);}catch(cause){throw nativeFailure(cause);}}
 async recipe(toolchain:LatexToolchainInfo,request:LatexWorkspaceCompileRequest){if(this.source.kind==='Static')return this.source.value.recipe(toolchain,request);try{return await this.source.value.recipe(toolchain,request);}catch(cause){throw nativeFailure(cause);}}
 async prepareDiagnostics(raw:string){if(this.source.kind==='Static')return new PreparedDiagnostics(this.source.value.diagnostics);try{return new PreparedDiagnostics(await this.source.value.diagnostics(raw));}catch(cause){throw nativeFailure(cause);}}
}
