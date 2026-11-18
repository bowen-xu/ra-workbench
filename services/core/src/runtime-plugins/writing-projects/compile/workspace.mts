// Original core/runtime_plugins/writing_projects/compile/workspace.rs, Workbench c54f796.
import type {AppStore} from '../../../storage/app-store.mts';
import type {AgentCompileSynctexQuery} from '../../../agent/compile-synctex.mts';
import type {LatexWorkspaceCompileRequest} from '../../../agent/writing-compile-contracts.mts';
import type {LatexToolchainInfo} from '@research-assistant/workbench-backend-sdk/writing-compile';
import type {Binding} from '../context.mts';
import type {ProjectOperation} from '../../native/index.mts';
import type {WritingError} from '../../../agent/writing-error.mts';
import {Domain} from './domain.mts';
import * as query from './query.mts';
import {detect} from './read.mts';
import {floatBits} from './synctex.mts';
import * as recipe from './workspace-recipe.mts';
export class AgentCompileSource implements AsyncDisposable {
  private constructor(private readonly domain:Domain,private readonly operation:ProjectOperation){}
  static async new(binding:Binding):Promise<AgentCompileSource>{const domain=new Domain(binding);return new AgentCompileSource(domain,await domain.operation());}
  async forward(request:AgentCompileSynctexQuery,path:string,line:number,column:number){if((await this.domain.call({kind:'validateForward',runId:null,relativePath:path,line})).kind!=='accepted')throw this.domain.mismatch();return query.forward(this.domain,request,path,line,column);}
  async inverse(request:AgentCompileSynctexQuery,page:number,x:number,y:number){if((await this.domain.call({kind:'validateInverse',runId:null,page,xBits:floatBits(x),yBits:floatBits(y)})).kind!=='accepted')throw this.domain.mismatch();return query.inverse(this.domain,request,page,x,y);}
  detect(store:AppStore){return detect(store,this.domain);}
  async recipe(toolchain:LatexToolchainInfo,request:LatexWorkspaceCompileRequest){if((await this.domain.call({kind:'validateToolchain',engine:request.engine,toolchain})).kind!=='accepted')throw this.domain.mismatch();let program;try{program=await recipe.program(toolchain);}catch(cause){throw this.domain.error(cause as WritingError);}const engine=await this.domain.call({kind:'engineArgument',engine:request.engine});if(engine.kind!=='engineArgument')throw this.domain.mismatch();const flags=await this.domain.call({kind:'flags',options:{draft:request.draft,stopOnFirstError:request.stopOnFirstError,fromScratch:request.fromScratch}});if(flags.kind!=='flags')throw this.domain.mismatch();try{return await recipe.assemble(program,toolchain,request,engine.argument,flags.flags);}catch(cause){throw this.domain.error(cause as WritingError);}}
  async diagnostics(output:string){const decision=await this.domain.call({kind:'diagnostics',rawOutput:output});if(decision.kind==='diagnostics')return decision.items;throw this.domain.mismatch();}
  async [Symbol.asyncDispose](){this.operation[Symbol.dispose]();}
}
