// Original core/runtime_plugins/project_files/context/independent.rs, Workbench c54f796. Inline ignored smoke test is deferred.
import type {Binding} from '../context.mts';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import type {ContextPrepareIntent,ContextPrepareSource} from '../../../data-interface/index.mts';
import {WorkerRetention} from '../../../agent/repository/index.mts';
import {WritingSubmissionError} from '../../../agent/writing-submission.mts';
import {ContextPrepareScopeFailure} from '../../../data-interface/sql-immediate/context-prepare/mutation.mts';
import {PrepareRequestSerde,observePreparationInventory} from '../../../agent/context-session.mts';
import {Error as PrepareError} from '../../../agent/context-session/prepare-status.mts';
import {observePreparationLabels} from '../../../agent/context-session/label-questions.mts';
export async function prepareIndependent(binding:Binding,database:SharedDatabase,command:ContextPrepareIntent,source:ContextPrepareSource){
  command={...command,request:PrepareRequestSerde.decode(PrepareRequestSerde.encode(command.request))};
  source={store:source.store.clone(),model:structuredClone(source.model)};
  const conversation=command.request.conversationId,operation=command.request.requestId,scopeRequired=command.request.resources.some(resource=>resource.kind==='manuscript');
  await using retention=new WorkerRetention();
  let result;try{result=await binding.run(database,operation,retention,scopeRequired,async(db,reader)=>{
    const labels=await observePreparationLabels(source.store,command.request.resources);
    const inventories=await observePreparationInventory(source.store,command.request);
    return db.prepareContextWithReader(command,{...source,labels,...(inventories===undefined?{}:{inventories})},reader);
  });}
  catch(cause){if(!(cause instanceof WritingSubmissionError))throw cause;throw PrepareError.runtime(cause,conversation,operation);}
  if(result instanceof ContextPrepareScopeFailure)throw PrepareError.scope(result,conversation,operation);
  return result;
}
