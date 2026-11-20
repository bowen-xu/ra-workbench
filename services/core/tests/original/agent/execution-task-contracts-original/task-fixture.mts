// Original tasks/tests.rs conversation/oneshot test fixtures, using the real supervisor.
import {randomUUID} from 'node:crypto';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {RunError} from '@research-assistant/agent-core/runner';
import {ModelError} from '@research-assistant/agent-core/model';
import {TaskRegistryError} from '../../../../src/agent/tasks.mts';
import type {AgentTaskRegistry, TaskCompletion, TaskEntry} from '../../../../src/agent/tasks.mts';
export const conversation=()=>ConversationId.fromUuid(randomUUID());
export const gate=<T=void,>()=>Promise.withResolvers<T>();
export const canceled=()=>new RunError('Model',new ModelError('Canceled'));
export const registryFailure=(kind:string)=>(error:unknown)=>error instanceof TaskRegistryError&&error.kind===kind;
// Original tasks.rs cfg(test) helper; the caller has fenced this exact scope.
export async function cancelAndWaitScope(registry: AgentTaskRegistry, conversations: readonly ConversationId[]): Promise<[ConversationId, TaskCompletion][]> {
  const tasks: [ConversationId, TaskEntry][] = [];
  for (const id of conversations) {
    const task = registry.state.tasks.get(id);
    if (task !== undefined) {void task.requestCancellation(); tasks.push([id, task]);}
  }
  const results: [ConversationId, TaskCompletion][] = [];
  for (const [id, task] of tasks) results.push([id, (await task.wait()).completion]);
  return results;
}
export const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
export async function withinFiveSeconds<T>(promise:Promise<T>):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('original five-second timeout elapsed')),5000);})]);}
  finally{clearTimeout(timer);}
}
