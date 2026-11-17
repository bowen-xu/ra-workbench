// Original cancellation.rs: durable sinks/commits are awaited; external owned futures are raced.
import {CancellationSignal} from '../ai/provider/cancellation.mts';
import {ModelTransport,ModelError,type ModelRequest,type ModelStream,type ToolCall} from '@research-assistant/agent-core/model';
import {TurnRunner,ToolExecutor,TurnInputSource,RunError,type RetryWait,type SamplingContext} from '@research-assistant/agent-core/runner';
export class AgentCancellation{
 constructor(readonly signalOwner=new CancellationSignal()){}
 static fromSignal(signal:CancellationSignal){return new AgentCancellation(signal);}
 clone(){return new AgentCancellation(this.signalOwner);}
 cancel(){return this.signalOwner.cancel();}
 cancelled(){return this.signalOwner.cancelled();}
 isCancelled(){return this.signalOwner.isCancelled();}
 commitIfActive<T>(commit:()=>T|Promise<T>){return this.signalOwner.commitIfActive(commit);}
}
export class CancellationRegistry{
 constructor(private readonly active=new Map<string,CancellationSignal>()){}
 clone(){return new CancellationRegistry(this.active);}
 register(requestId:string,exclusive:boolean){if(! /[^\p{White_Space}]/u.test(requestId)||Buffer.byteLength(requestId)>200||this.active.has(requestId)||exclusive&&this.active.size!==0)throw new Error('cancellation registry rejected');const signal=new CancellationSignal();this.active.set(requestId,signal);return signal;}
 async cancel(requestId:string){const signal=this.active.get(requestId.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,''));if(!signal)return false;await signal.cancel();return true;}
 remove(requestId:string){this.active.delete(requestId);}
}
export function runCancellableTurn(runner:TurnRunner,turnId:string,request:ModelRequest,cancellation:AgentCancellation){return runCancellableTurnWithInputAndWait(runner,turnId,request,cancellation,null,null);}
export function runCancellableTurnWithInput(runner:TurnRunner,turnId:string,request:ModelRequest,cancellation:AgentCancellation,input:TurnInputSource|null){return runCancellableTurnWithInputAndWait(runner,turnId,request,cancellation,input,null);}
export function runCancellableTurnWithInputAndWait(runner:TurnRunner,turnId:string,request:ModelRequest,cancellation:AgentCancellation,input:TurnInputSource|null,retryWait:RetryWait|null){return runCancellableTurnWithSamplingContext(runner,turnId,request,cancellation,input,retryWait,null);}
export function runCancellableTurnWithSamplingContext(runner:TurnRunner,turnId:string,request:ModelRequest,cancellation:AgentCancellation,input:TurnInputSource|null,retryWait:RetryWait|null,context:SamplingContext|null){const owned=new TurnRunner({transport:new CancellableTransport(runner.transport,cancellation.clone()),tools:new CancellableTools(runner.tools,cancellation.clone()),sink:runner.sink,ids:runner.ids,limits:runner.limits});return owned.runWithSamplingContext(turnId,request,new CancellableInput(input,cancellation),retryWait??new ImmediateRetryWait(),context);}
class ImmediateRetryWait implements RetryWait{async wait(_delay:bigint){}}
const cancelled=()=>RunError.fromModel(new ModelError('Canceled'));
class CancellableInput extends TurnInputSource{
 constructor(private readonly inner:TurnInputSource|null,private readonly cancellation:AgentCancellation){super();}
 private check(){if(this.cancellation.isCancelled())throw cancelled();}
 async sealForStop(turnId:string){this.check();await this.inner?.sealForStop(turnId);this.check();}
 async hasPending(turnId:string){this.check();const pending=this.inner?await this.inner.hasPending(turnId):false;this.check();return pending;}
 async hasPendingOrSeal(turnId:string){this.check();const pending=this.inner?await this.inner.hasPendingOrSeal(turnId):false;this.check();return pending;}
 async drain(turnId:string,finishIfEmpty:boolean){this.check();const messages=this.inner?await this.inner.drain(turnId,finishIfEmpty):[];this.check();return messages;}
}
export class CancellableTransport extends ModelTransport{
 constructor(private readonly inner:ModelTransport,private readonly cancellation:AgentCancellation){super();}
 toolOutputHistoryPrepared(){return this.inner.toolOutputHistoryPrepared();}
 toolOutputPolicy(){return this.inner.toolOutputPolicy();}
 async preTurnCompaction(turn:string,model:Parameters<ModelTransport['preTurnCompaction']>[1],active:bigint|null){const result=await this.cancellation.signalOwner.race(this.inner.preTurnCompaction(turn,model,active));if(!result.ok)throw new ModelError('Canceled');return result.value;}
 async prepareContextPolicy(){const result=await this.cancellation.signalOwner.race(this.inner.prepareContextPolicy());if(!result.ok)throw new ModelError('Canceled');return result.value;}
 contextAccounting(){return this.inner.contextAccounting();}
 capabilities(){return this.inner.capabilities();}
 supportsNamespaceTools(){return this.inner.supportsNamespaceTools();}
 async startTextCompaction(request:ModelRequest){const result=await this.cancellation.signalOwner.race(this.inner.startTextCompaction(request));if(!result.ok)throw new ModelError('Canceled');return new CancellableStream(result.value,this.cancellation.clone());}
 async start(request:ModelRequest){const result=await this.cancellation.signalOwner.race(this.inner.start(request));if(!result.ok)throw new ModelError('Canceled');return new CancellableStream(result.value,this.cancellation.clone());}
}
export class CancellableStream implements ModelStream{
 constructor(private readonly inner:ModelStream,private readonly cancellation:AgentCancellation){}
 async next(){const result=await this.cancellation.signalOwner.race(this.inner.next());if(!result.ok)throw new ModelError('Canceled');return result.value;}
}
export class CancellableTools extends ToolExecutor{
 constructor(private readonly inner:ToolExecutor,private readonly cancellation:AgentCancellation){super();}
 childCreationIntent(call:ToolCall){return this.inner.childCreationIntent(call);}
 resolveName(name:string){return this.inner.resolveName(name);}
 resolveQualifiedName(namespace:string|null,name:string){return this.inner.resolveQualifiedName(namespace,name);}
 supportsParallel(call:ToolCall){return this.inner.supportsParallel(call);}
 cancellationSafeToDrop(call:ToolCall){return this.inner.cancellationSafeToDrop(call);}
 requiresResultReceipt(call:ToolCall){return this.inner.requiresResultReceipt(call);}
 cancelPending(call:ToolCall){return this.inner.cancelPending(call);}
 async finalizationCall(){if(this.cancellation.isCancelled())throw cancelled();const call=await this.inner.finalizationCall();if(this.cancellation.isCancelled())throw cancelled();return call;}
 releaseForFinalization(){return this.inner.releaseForFinalization();}
 resultCommitted(call:ToolCall){return this.inner.resultCommitted(call);}
 validate(call:ToolCall){if(this.cancellation.isCancelled())throw cancelled();return this.inner.validate(call);}
 async authorizeAndExecute(call:ToolCall){if(this.cancellation.isCancelled())throw cancelled();const safe=this.inner.cancellationSafeToDrop(call);let terminal=false;const execution=this.inner.authorizeAndExecute(structuredClone(call)).then(value=>{terminal=true;return {ok:true as const,value};},error=>{terminal=true;return {ok:false as const,error};});const result=await Promise.race([execution,this.cancellation.cancelled().then(()=>({cancelled:true as const}))]);if(!('cancelled'in result)){if(result.ok)return result.value;throw result.error;}if(terminal){const completed=await execution;if(completed.ok)return completed.value;throw completed.error;}if(safe){await this.inner.dropCancelledExecution(call);throw cancelled();}let notificationError:unknown;try{await this.inner.cancelPending(call);}catch(cause){notificationError=cause;}const completed=await execution;if(completed.ok)return completed.value;throw notificationError??completed.error;}
}
