// Original content/gc_manager.rs. Each synchronous state transition runs in one Node turn.
import {ContentError} from './error.mts';
import type {ContentGcStatus} from './model.mts';
interface SharedState{phase:string;readonly cancelled:Int32Array}
export class ContentGcManager {
 constructor(private readonly shared:SharedState={phase:'idle',cancelled:new Int32Array(new SharedArrayBuffer(4))}){}
 clone(){return new ContentGcManager(this.shared);}
 begin(){if(this.shared.phase!=='idle')throw new ContentError('Busy');Atomics.store(this.shared.cancelled,0,0);this.shared.phase='backfill';}
 setPhase(phase:string){this.shared.phase=phase;}
 finish(){this.shared.phase='idle';Atomics.store(this.shared.cancelled,0,0);}
 cancel(){const running=this.shared.phase!=='idle';if(running)Atomics.store(this.shared.cancelled,0,1);return running;}
 checkCancelled(){if(Atomics.load(this.shared.cancelled,0)!==0)throw new ContentError('Cancelled');}
 status():ContentGcStatus{return {phase:this.shared.phase,isCancellable:this.shared.phase!=='idle'};}
}
