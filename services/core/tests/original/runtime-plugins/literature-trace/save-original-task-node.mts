/** Node bindings for original test tasks and mpsc. Original closures stay in the
 * caller; physical SQL/process work stays with its existing producer. */
import {setImmediate} from 'node:timers/promises';
import {OwnedTask, NativeWaitTimeout, waitOwned} from '../../../../src/runtime-plugins/native/owned-task.mts';
import type {Receiver, Sender, SourceTask, SaveTaskPlatform} from './save-original-task-contract.mts';

export class TaskCancelled extends Error {
  constructor(){super('original task observation cancelled');this.name='TaskCancelled';}
}

class NodeTask<T> implements SourceTask<T> {
  readonly promise:Promise<T>;
  readonly settled:Promise<PromiseSettledResult<T>>;
  private readonly observer=new AbortController();
  private readonly owned:OwnedTask<T>;
  private started=false;
  finished=false;
  constructor(action:()=>Promise<T>){
    this.owned=new OwnedTask(async()=>{this.started=true;return action();});
    this.settled=this.owned.promise.then(value=>{this.finished=true;return{status:'fulfilled',value} as const;},reason=>{this.finished=true;return{status:'rejected',reason} as const;});
    this.promise=waitOwned(this.owned.promise,this.observer.signal);
    // A caller may cancel before attaching its join observer. Retain both the
    // accepted outcome and the public join rejection until that caller awaits.
    void this.promise.catch(()=>undefined);
  }
  abort():void{
    if(!this.started)this.owned.abort();
    this.observer.abort(new TaskCancelled());
  }
}

interface Waiter<T>{resolve(value:T):void;reject(reason:unknown):void;timer:ReturnType<typeof setTimeout>|undefined;}
function channel<T>():readonly[Sender<T>,Receiver<T>]{
  const values:{value:T}[]=[],waiters:Waiter<T>[]=[];
  function receive(milliseconds?:number):Promise<T>{
    if(milliseconds!==undefined&&(!Number.isFinite(milliseconds)||milliseconds<0))throw new TypeError('invalid original channel deadline');
    const buffered=values.shift();if(buffered!==undefined)return Promise.resolve(buffered.value);
    return new Promise((resolve,reject)=>{
      const waiter:Waiter<T>={resolve,reject,timer:undefined};waiters.push(waiter);
      if(milliseconds!==undefined)waiter.timer=setTimeout(()=>{const index=waiters.indexOf(waiter);if(index>=0){waiters.splice(index,1);reject(new NativeWaitTimeout());}},milliseconds);
    });
  }
  return[{send(value){const waiter=waiters.shift();if(waiter===undefined)values.push({value});else{if(waiter.timer!==undefined)clearTimeout(waiter.timer);waiter.resolve(value);}}},
    {recv:()=>receive(),recvTimeout:milliseconds=>receive(milliseconds)}];
}

/** Tokio Notify stores at most one permit when no waiter is enrolled. */
export function notify():{notifyOne():void;notified():Promise<void>}{
  let permit=false;const waiters:(()=>void)[]=[];
  return{notifyOne(){const next=waiters.shift();if(next===undefined)permit=true;else next();},notified(){if(permit){permit=false;return Promise.resolve();}return new Promise(resolve=>waiters.push(resolve));}};
}

export const platform={
  spawn<T>(action:()=>Promise<T>):SourceTask<T>{return new NodeTask(action);},
  // JS closures are not serializable workers. These original closures now await
  // channels and dispatch physical SQL through the actual retained SQL worker.
  spawnBlocking<T>(action:()=>Promise<T>|T):SourceTask<T>{return new NodeTask(async()=>action());},
  channel,
  isCancelled(cause:unknown):boolean{return cause instanceof TaskCancelled;},
  isElapsed(cause:unknown):boolean{return cause instanceof NativeWaitTimeout;},
  isFinished<T>(task:SourceTask<T>):boolean{if(!(task instanceof NodeTask))throw new TypeError('foreign original task');return task.finished;},
  async pollPending<T>(pending:Promise<T>):Promise<boolean>{let unfinished=true;void pending.then(()=>{unfinished=false;},()=>{unfinished=false;});await setImmediate();return unfinished;},
  notify,
} satisfies SaveTaskPlatform & {
  isElapsed(cause:unknown):boolean;
  isFinished<T>(task:SourceTask<T>):boolean;
  pollPending<T>(pending:Promise<T>):Promise<boolean>;
  notify():ReturnType<typeof notify>;
};
