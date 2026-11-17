// Original compile_activity.rs; the same manager holds manuscript admission through the original action.
import {AsyncMutex} from './storage/synchronization.mts';
import {WritingError} from './agent/writing-error.mts';
export class CompileCancellation {
 private readonly flag=new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
 load(){return Atomics.load(this.flag,0)!==0;}
 store(value:boolean){Atomics.store(this.flag,0,value?1:0);}
}
interface ActiveCompile {readonly manuscriptId:string;readonly cancellation:CompileCancellation}
export class CompileManager {
 constructor(private readonly active=new AsyncMutex(new Map<string,ActiveCompile>())){}
 clone(){return new CompileManager(this.active);}
 private async lock(){try{return await this.active.acquire();}catch{throw new WritingError('Process','编译任务管理器不可用');}}
 async withIdleManuscript<T>(id:string,action:()=>Promise<T>|T):Promise<T>{const guard=await this.lock();try{if([...guard.value.values()].some(value=>value.manuscriptId===id))throw new WritingError('CompileAlreadyRunning');return await action();}finally{guard.release();}}
 async register(runId:string,manuscriptId:string){const guard=await this.lock();try{if([...guard.value.values()].some(value=>value.manuscriptId===manuscriptId))throw new WritingError('CompileAlreadyRunning');const cancellation=new CompileCancellation();guard.value.set(runId,{manuscriptId,cancellation});return cancellation;}finally{guard.release();}}
 async cancel(runId:string){const guard=await this.lock();try{const compile=guard.value.get(runId);if(compile===undefined)throw new WritingError('CompileRunNotFound');compile.cancellation.store(true);}finally{guard.release();}}
 async finish(runId:string){let guard;try{guard=await this.active.acquire();}catch{return;}try{guard.value.delete(runId);}finally{guard.release();}}
}
