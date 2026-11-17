// Original note_export/jobs.rs: single CAS winner for publication/cancellation and independent two-job admission.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
const RUNNING=0,CANCELLED=1,PUBLISHING=2,UuidSerde=defineSerde<string>({kind:'uuid'});
export class NoteExportJobs{
 private readonly jobs=new Map<string,ExportJob>();
 begin(id:string){try{UuidSerde.decode(encodeJsonValue(id));}catch{throw new Error('NOTE_EXPORT_JOB_INVALID：任务 ID 无效。');}if(this.jobs.has(id))throw new Error('NOTE_EXPORT_JOB_EXISTS：任务 ID 已使用。');if(this.jobs.size>=2)throw new Error('NOTE_EXPORT_BUSY：已有两个导出任务，请先完成或停止其中一个。');this.jobs.set(id,new ExportJob());}
 get(id:string){const job=this.jobs.get(id);if(!job)throw new Error('NOTE_EXPORT_JOB_NOT_FOUND：导出任务不存在。');return job;}
 cancel(id:string){return this.jobs.get(id)?.cancel()??false;}
 release(id:string){const job=this.jobs.get(id);this.jobs.delete(id);job?.cancel();}
}
export class ExportJob{
 private readonly state=new Int32Array(new SharedArrayBuffer(8));
 private readonly notification=new AbortController();
 get cancelled(){return this.notification.signal;}
 claim(){this.check();if(Atomics.exchange(this.state,1,1)!==0)throw new Error('NOTE_EXPORT_JOB_STARTED：任务已开始。');}
 check(){if(Atomics.load(this.state,0)===CANCELLED)throw new Error('NOTE_EXPORT_CANCELLED：导出已停止。');}
 cancel(){if(Atomics.compareExchange(this.state,0,RUNNING,CANCELLED)!==RUNNING)return false;this.notification.abort();return true;}
 beginPublish(){if(Atomics.compareExchange(this.state,0,RUNNING,PUBLISHING)!==RUNNING)throw new Error('NOTE_EXPORT_CANCELLED：导出已停止。');}
}
