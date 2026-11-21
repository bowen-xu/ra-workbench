// Test-only adaptation of tokio Notify / oneshot; one permit is retained without a waiter.
export class Notify {
  private permit=false;private readonly waiters:Array<()=>void>=[];
  notifyOne():void{const waiter=this.waiters.shift();if(waiter)waiter();else this.permit=true;}
  notifyWaiters():void{for(const waiter of this.waiters.splice(0))waiter();}
  notified(signal?:AbortSignal):Promise<void>{
    if(signal?.aborted)return Promise.reject(signal.reason);
    if(this.permit){this.permit=false;return Promise.resolve();}
    return new Promise((resolve,reject)=>{
      const waiter=()=>{signal?.removeEventListener('abort',abort);resolve();};
      const abort=()=>{const index=this.waiters.indexOf(waiter);if(index>=0)this.waiters.splice(index,1);reject(signal?.reason);};
      this.waiters.push(waiter);signal?.addEventListener('abort',abort,{once:true});
    });
  }
}
