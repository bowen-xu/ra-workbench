import type {WriterLease,HistoryQuery} from '@research-assistant/agent-core/conversation';
import type {TurnOutcome} from '@research-assistant/agent-core/protocol';
// Original service/tests.rs helpers, consuming the already transferred migrate-through-67 setup.
import {AgentEvent,type EventPayload} from '@research-assistant/agent-core/protocol';import {randomUUID} from 'node:crypto';import {serviceSetup,serviceStart,event,uuid} from '../repository/session-fixture.mts';import {AgentSessionService} from '../../../../src/agent/service.mts';import {SqliteConversationStore} from '../../../../src/agent/repository/index.mts';import {temporary,open,shared,migrateThrough} from '../repository-catalog-original/fixture.mts';import {Notify} from '../cancellation-source-child-original/notify.mts';import type {Connection} from '../../../../src/storage/connection.mts';export {serviceSetup,serviceStart,event,uuid,randomUUID as id,AgentSessionService,SqliteConversationStore,temporary,open,shared,migrateThrough,Notify};
export const phase=(turn=uuid(2)):EventPayload=>({type:'phaseChanged',turnId:turn,phase:'runningModel'});
export const finish=(turn=uuid(2),outcome:TurnOutcome='completed'):EventPayload=>({type:'turnFinished',turnId:turn,outcome});
export async function begin(service:AgentSessionService,conversation:string,turn:string,modelId='fixture'){await service.commitPayload(conversation,randomUUID(),{type:'turnStarted',turnId:turn,contextSnapshotId:randomUUID(),model:{providerId:modelId,modelId,revision:null},taskKind:'regular'});}
export const code=(name:string)=>(e:unknown)=>e instanceof Error&&'code'in e&&e.code===name;
export async function deadline<T>(ms:number,work:Promise<T>){let timer:ReturnType<typeof setTimeout>;try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(`original timeout ${ms} ms`)),ms);})]);}finally{clearTimeout(timer!);}}
export function deferred<T=void>(){return Promise.withResolvers<T>();}
export function observe<T>(work:Promise<T>){let settled=false;const promise=work.then(value=>{settled=true;return value;},error=>{settled=true;throw error;});return{promise,isFinished:()=>settled};}
export class GatedHistoryStore{
 calls=0;constructor(readonly inner:SqliteConversationStore<AgentEvent>,readonly firstPageReady:Notify,readonly releaseFirstPage:Notify){}
 reserveWriter(lease:WriterLease){return this.inner.reserveWriter(lease);}create(lease:WriterLease){return this.inner.create(lease);}resume(lease:WriterLease){return this.inner.resume(lease);}append(lease:WriterLease,items:readonly AgentEvent[]){return this.inner.append(lease,items);}persist(lease:WriterLease){return this.inner.persist(lease);}flush(lease:WriterLease){return this.inner.flush(lease);}shutdown(lease:WriterLease){return this.inner.shutdown(lease);}discard(lease:WriterLease){return this.inner.discard(lease);}
 async history(query:HistoryQuery){const first=this.calls++===0,page=await this.inner.history(query);if(first){this.firstPageReady.notifyOne();await this.releaseFirstPage.notified();}return page;}
}
