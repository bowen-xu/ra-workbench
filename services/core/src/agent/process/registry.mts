// Original authoritative workspace-scoped registry. Admission closes before cancellation and unresolved results stay owned.
import {randomUUID} from 'node:crypto';
import {validateManifest,type WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import {AsyncMutex} from '../../storage/synchronization.mts';
import {ProcessError} from '../process.mts';
import {ProcessSession,type ProcessCancellation} from './session.mts';
import type {TerminalSize} from './pty.mts';
const MESSAGES={Invalid:'invalid process scope',NotFound:'process is absent or belongs to another scope',Closing:'process registry is closing',Capacity:'process registry is full',Busy:'process still owns pending work',Unavailable:'process registry unavailable'};
export class ProcessRegistryError extends Error{constructor(readonly kind:keyof typeof MESSAGES|'Process',readonly original?:ProcessError){super(kind==='Process'?original!.message:MESSAGES[kind],original===undefined?undefined:{cause:original});this.name='ProcessRegistryError';}}
interface Entry{scope:WorkspaceIdentity;session:ProcessSession;mutex:AsyncMutex<ProcessSession>;busy:number;cancel:ProcessCancellation}
const same=(a:WorkspaceIdentity,b:WorkspaceIdentity)=>a.lease_id===b.lease_id&&a.conversation_id===b.conversation_id&&a.turn_id===b.turn_id&&a.environment_id===b.environment_id;
const turnKey=(conversation:string,turn:string)=>conversation+'\0'+turn;
export class ProcessRegistry implements Disposable{
 private closing=false;private readonly entries=new Map<string,Entry>();private readonly activeTurns=new Set<string>();
 ensureScopeEmpty(scope:WorkspaceIdentity){if([...this.entries.values()].some(entry=>same(entry.scope,scope)))throw new ProcessRegistryError('Busy');}
 beginTurn(conversation:string,turn:string){if(conversation==='00000000-0000-0000-0000-000000000000'||turn==='00000000-0000-0000-0000-000000000000')throw new ProcessRegistryError('Invalid');if(this.closing)throw new ProcessRegistryError('Closing');if(this.activeTurns.size>=128)throw new ProcessRegistryError('Capacity');const key=turnKey(conversation,turn);if(this.activeTurns.has(key))throw new ProcessRegistryError('Busy');this.activeTurns.add(key);}
 stopTurn(conversation:string,turn:string){this.activeTurns.delete(turnKey(conversation,turn));for(const entry of this.entries.values())if(entry.scope.conversation_id===conversation&&entry.scope.turn_id===turn)entry.cancel.cancel();}
 async finishTurn(conversation:string,turn:string){this.activeTurns.delete(turnKey(conversation,turn));const entries=[...this.entries.values()].filter(entry=>entry.scope.conversation_id===conversation&&entry.scope.turn_id===turn);for(const entry of entries)entry.cancel.cancel();let failed=false;for(const entry of entries)await this.lock(entry,async session=>{try{await session.finish();if(!session.safelyFinished())failed=true;}catch{failed=true;}});if(failed)throw new ProcessRegistryError('Busy');}
 start(scope:WorkspaceIdentity,launch:()=>ProcessSession){try{validateManifest({schema_version:1,identity:scope,files:[]});}catch{throw new ProcessRegistryError('Invalid');}if(this.closing)throw new ProcessRegistryError('Closing');if(this.entries.size>=16)throw new ProcessRegistryError('Capacity');if([...this.entries.values()].some(entry=>entry.scope.lease_id===scope.lease_id))throw new ProcessRegistryError('Busy');if(!this.activeTurns.has(turnKey(scope.conversation_id,scope.turn_id)))throw new ProcessRegistryError('Closing');let session:ProcessSession;try{session=launch();}catch(cause){throw cause instanceof ProcessError?new ProcessRegistryError('Process',cause):cause;}const id=randomUUID();this.entries.set(id,{scope:structuredClone(scope),session,mutex:new AsyncMutex(session),busy:0,cancel:session.cancellation()});return id;}
 private entry(scope:WorkspaceIdentity,id:string){const value=this.entries.get(id);if(!value||!same(value.scope,scope))throw new ProcessRegistryError('NotFound');return value;}
 private async lock<T>(entry:Entry,action:(session:ProcessSession)=>Promise<T>){entry.busy++;try{return await entry.mutex.run(action);}catch(cause){throw cause instanceof ProcessError?new ProcessRegistryError('Process',cause):cause;}finally{entry.busy--;}}
 poll(scope:WorkspaceIdentity,id:string,intervalMs:number){return this.lock(this.entry(scope,id),session=>session.poll(intervalMs));}
 write(scope:WorkspaceIdentity,id:string,bytes:Uint8Array){if(bytes.length>64*1024)throw new ProcessRegistryError('Invalid');return this.lock(this.entry(scope,id),session=>session.write(bytes));}
 closeInput(scope:WorkspaceIdentity,id:string){return this.lock(this.entry(scope,id),async session=>session.closeInput());}
 resize(scope:WorkspaceIdentity,id:string,size:TerminalSize){return this.lock(this.entry(scope,id),session=>session.resize(size));}
 interrupt(scope:WorkspaceIdentity,id:string){return this.lock(this.entry(scope,id),session=>session.interrupt());}
 cancel(scope:WorkspaceIdentity,id:string){this.entry(scope,id).cancel.cancel();}
 cancelTurn(conversation:string,turn:string){for(const entry of this.entries.values())if(entry.scope.conversation_id===conversation&&entry.scope.turn_id===turn)entry.cancel.cancel();}
 forget(scope:WorkspaceIdentity,id:string){const entry=this.entry(scope,id);if(entry.busy!==0||!entry.session.safelyFinished())throw new ProcessRegistryError('Busy');this.entries.delete(id);}
 beginShutdown(){this.closing=true;this.activeTurns.clear();for(const entry of this.entries.values())entry.cancel.cancel();}
 async shutdown(){this.beginShutdown();const entries=[...this.entries.values()];let failed=false;for(const entry of entries)await this.lock(entry,async session=>{try{await session.finish();if(!session.safelyFinished())failed=true;}catch{failed=true;}});if(failed)throw new ProcessRegistryError('Busy');this.entries.clear();}
 [Symbol.dispose](){try{this.beginShutdown();}catch{}}
}
