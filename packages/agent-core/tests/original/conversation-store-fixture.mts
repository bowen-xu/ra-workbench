// Original tests/support/mod.rs TestStore, Workbench c54f796; synthetic memory only.
import {StoreError} from '@research-assistant/agent-core/conversation';
import type {ConversationStore,WriterLease,HistoryQuery,HistoryPage} from '@research-assistant/agent-core/conversation';
interface Pending{lease:WriterLease;items:string[]}
const matches=(a:WriterLease,b:WriterLease)=>a.conversation_id===b.conversation_id&&a.writer_id===b.writer_id;
export class TestStore implements ConversationStore<string>{
 cloneItem(item:string):string{return item;}
 readonly committed=new Map<string,string[]>();readonly writers=new Map<string,Pending>();#appendCalls=0;
 failHistory=false;failFlush=false;failCreateAfterReservation=false;readonly createReserved=Promise.withResolvers<void>();
 #pause:{promise:Promise<void>;resolve:()=>void;reject:(error:unknown)=>void;active:boolean}|null=null;
 pauseNextCreate():{send:()=>boolean}{const wait=Promise.withResolvers<void>(),pause={promise:wait.promise,resolve:()=>wait.resolve(),reject:wait.reject,active:true};this.#pause=pause;return{send:()=>{if(!pause.active)return false;pause.active=false;pause.resolve();return true;}};}
 hasWriter(lease:WriterLease):boolean{const writer=this.writers.get(lease.conversation_id);return writer!==undefined&&matches(writer.lease,lease);}
 appendCalls():number{return this.#appendCalls;}
 private pending(lease:WriterLease):Pending{const pending=this.writers.get(lease.conversation_id);if(pending===undefined||!matches(pending.lease,lease))throw new StoreError('WriterConflict');return pending;}
 private commitPending(lease:WriterLease,close:boolean):bigint{
  if(this.failFlush){this.failFlush=false;throw new StoreError('Unavailable');}const pending=this.pending(lease),items=pending.items;pending.items=[];const committed=this.committed.get(lease.conversation_id)??[];committed.push(...items);this.committed.set(lease.conversation_id,committed);if(close)this.writers.delete(lease.conversation_id);return BigInt(committed.length);
 }
 reserveWriter(lease:WriterLease):void{if(this.writers.has(lease.conversation_id))throw new StoreError('WriterConflict');this.writers.set(lease.conversation_id,{lease:structuredClone(lease),items:[]});}
 async create(lease:WriterLease,signal?:AbortSignal):Promise<void>{
  if(this.committed.has(lease.conversation_id))throw new StoreError('AlreadyExists');this.pending(lease);this.createReserved.resolve();const wait=this.#pause;this.#pause=null;
  if(wait!==null){const abort=()=>{if(!wait.active)return;wait.active=false;wait.reject(new DOMException('conversation operation canceled','AbortError'));};signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();try{await wait.promise;}finally{signal?.removeEventListener('abort',abort);}}
  if(this.failCreateAfterReservation){this.failCreateAfterReservation=false;throw new StoreError('Unavailable');}
 }
 async resume(lease:WriterLease):Promise<void>{if(!this.committed.has(lease.conversation_id))throw new StoreError('NotFound',{conversation_id:lease.conversation_id});this.pending(lease);}
 async append(lease:WriterLease,items:readonly string[]):Promise<void>{this.pending(lease).items.push(...items);this.#appendCalls+=1;}
 async persist(lease:WriterLease):Promise<bigint>{return this.commitPending(lease,false);}
 async flush(lease:WriterLease):Promise<bigint>{return this.commitPending(lease,false);}
 async shutdown(lease:WriterLease):Promise<bigint>{return this.commitPending(lease,true);}
 discard(lease:WriterLease):void{if(this.hasWriter(lease))this.writers.delete(lease.conversation_id);}
 async history(query:HistoryQuery):Promise<HistoryPage<string>>{
  if(this.failHistory){this.failHistory=false;throw new StoreError('CorruptHistory');}const items=this.committed.get(query.conversation_id);if(items===undefined)throw new StoreError('NotFound',{conversation_id:query.conversation_id});
  if(query.offset<0n||query.offset>(1n<<64n)-1n)throw new StoreError('InvalidPage');const page=query.offset>=BigInt(items.length)?[]:items.slice(Number(query.offset),Number(query.offset)+query.limit()),next=query.offset+BigInt(page.length);
  return{items:page,next_offset:next<BigInt(items.length)?next:null,durable_count:BigInt(items.length)};
 }
}
