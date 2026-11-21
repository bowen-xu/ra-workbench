/** Complete original cfg(test, debug_assertions, development-data) GenerationAccess helper. */
import type {DatabaseGuard} from '../../../../../src/data-interface/index.mts';
import * as state from '../../../../../src/ai/run-state-repository.mts';
export class GenerationAccess {
  constructor(private readonly db:DatabaseGuard){}
  begin(run:string,kind:string,input:string|null){return state.beginStage(this.db.raw,run,kind,input);}
  complete(stage:string,completion:state.StageCompletion){return state.completeStage(this.db.raw,stage,completion);}
  finish(run:string,status:string,code:string|null,message:string|null,usage:readonly[bigint,bigint,bigint,bigint]|null){return state.finishRunGuarded(this.db,run,status,code,message,usage);}
}
