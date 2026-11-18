// Test-only adaptation of tokio Notify / oneshot; one permit is retained without a waiter.
export class Notify {
  private permit=false;private readonly waiters:Array<()=>void>=[];
  notifyOne():void{const waiter=this.waiters.shift();if(waiter)waiter();else this.permit=true;}
  notified():Promise<void>{if(this.permit){this.permit=false;return Promise.resolve();}return new Promise(resolve=>this.waiters.push(resolve));}
}
