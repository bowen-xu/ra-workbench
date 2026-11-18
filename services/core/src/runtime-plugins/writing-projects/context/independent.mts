// Original core/runtime_plugins/writing_projects/context/independent.rs, Workbench c54f796. Inline ignored smoke test is deferred.
import type {Binding} from '../context.mts';
import type {SharedDatabase} from '../../../data-interface/database.mts';
import type {ContextPrepareIntent,ContextPrepareSource} from '../../../data-interface/index.mts';
import {type WorkerRetention} from '../../../agent/repository/index.mts';
import {Error as PrepareError} from '../../../agent/context-session/prepare-status.mts';
export async function prepareIndependent(binding:Binding,database:SharedDatabase,command:ContextPrepareIntent,source:ContextPrepareSource){const conversation=command.request.conversationId,operation=command.request.requestId,scopeRequired=command.request.resources.some(resource=>resource.kind==='Manuscript');let result;try{result=await binding.run(database,operation,new WorkerRetention(),scopeRequired,(db,reader)=>db.prepareContextWithReader(command,source,reader));}catch(cause){throw PrepareError.runtime(cause,conversation,operation);}if(!result.ok)throw PrepareError.scope(result.error,conversation,operation);return result.value;}
