/** Original benchmark/metrics.rs: occupancy is not cumulative disk writes. */
import assert from'node:assert/strict';import{stat,readdir}from'node:fs/promises';import path from'node:path';
import type{Connection}from'../../../services/core/src/storage/connection.mts';
import{platform}from'./benchmark-platform-node.mts';
/** Only raw OS/SQLite ABI calls are platform-bound. No benchmark work is dispatched there. */
export interface BenchmarkPlatform{
 installStatementTrace(db:Connection,callback:(statement:bigint)=>number):number;
 statementSql(statement:bigint):Uint8Array|null;
 cacheWriteStatus(db:Connection):{code:number;current:number;high:number};
 procPidRusageV4(pid:number):{code:number;ri_diskio_byteswritten:bigint;ri_diskio_bytesread:bigint;ri_resident_size:bigint};
 getrusageSelf():{code:number;ru_utime:{tv_sec:bigint;tv_usec:bigint};ru_stime:{tv_sec:bigint;tv_usec:bigint}};
}
export interface SqlCounts{commits:bigint;body_updates:bigint;rewritten_body_bytes:bigint;materialization_batches:bigint;materialized_records:bigint;}
export class SqlCounters{
 private readonly values=new BigUint64Array(new SharedArrayBuffer(5*8));
 static async install(db:Connection,counts:SqlCounters):Promise<void>{
 db.function('synthetic_body_write',{deterministic:true,innocuous:true,directOnly:false},(body:unknown)=>{const bytes=typeof body==='string'?Buffer.from(body):body;if(!(bytes instanceof Uint8Array))throw new TypeError('synthetic_body_write requires text/blob bytes');Atomics.add(counts.values,1,1n);Atomics.add(counts.values,2,BigInt(bytes.length));return 0n;});
  await db.exec('create temp trigger synthetic_body_counter after update of body on main.agent_messages begin select synthetic_body_write(new.body); end;');
 db.function('synthetic_materialized',{deterministic:true,innocuous:true,directOnly:false},(records:unknown)=>{if(typeof records!=='number'&&typeof records!=='bigint')throw new TypeError('materialized count is not an integer');const value=BigInt(records);assert.ok(value>=0n);Atomics.add(counts.values,3,1n);Atomics.add(counts.values,4,value);return 0n;});
  await db.exec('create temp trigger synthetic_materialized_counter after update of materialized_position on main.data_runtime_state when new.materialized_position>old.materialized_position begin select synthetic_materialized(new.materialized_position-old.materialized_position); end;');
  assert.equal(platform.installStatementTrace(db,statement=>traceCommit(counts,statement)),0);
 }
 addCommit():void{Atomics.add(this.values,0,1n);}
 reset():void{for(let i=0;i<5;i++)Atomics.store(this.values,i,0n);}
 snapshot():SqlCounts{return{commits:Atomics.load(this.values,0),body_updates:Atomics.load(this.values,1),rewritten_body_bytes:Atomics.load(this.values,2),materialization_batches:Atomics.load(this.values,3),materialized_records:Atomics.load(this.values,4)};}
}
export function traceCommit(counts:SqlCounters,statement:bigint):number{
 const sql=platform.statementSql(statement);if(sql!==null){let start=0;const white=(b:number)=>b===9||b===10||b===11||b===12||b===13||b===32;while(start<sql.length&&white(sql[start]))start++;let end=start;while(end<sql.length&&!white(sql[end]))end++;const command=Buffer.from(sql.subarray(start,end)).toString('latin1').replace(/[a-z]/g,char=>char.toUpperCase());if(command==='COMMIT'||command==='END')counts.addCommit();}return 0;
}
export function cacheWrites(db:Connection):bigint{const result=platform.cacheWriteStatus(db);assert.equal(result.code,0);return BigInt(result.current);}
export interface ProcessSample{disk_written_bytes:bigint|null;disk_read_bytes:bigint|null;user_cpu_us:bigint|null;system_cpu_us:bigint|null;resident_bytes:bigint|null;}
const emptySample=():ProcessSample=>({disk_written_bytes:null,disk_read_bytes:null,user_cpu_us:null,system_cpu_us:null,resident_bytes:null});
function cpuSample():readonly[bigint|null,bigint|null]{const result=platform.getrusageSelf();if(result.code!==0)return[null,null];const micros=(time:{tv_sec:bigint;tv_usec:bigint}):bigint|null=>{if(time.tv_sec<0n||time.tv_usec<0n)return null;const seconds=time.tv_sec*1000000n;if(seconds>0xffffffffffffffffn)return null;const value=seconds+time.tv_usec;return value>0xffffffffffffffffn?null:value;};return[micros(result.ru_utime),micros(result.ru_stime)];}
export function processSample():ProcessSample{if(process.platform!=='darwin')return emptySample();const usage=platform.procPidRusageV4(process.pid);if(usage.code!==0)return emptySample();const[user_cpu_us,system_cpu_us]=cpuSample();return{disk_written_bytes:usage.ri_diskio_byteswritten,disk_read_bytes:usage.ri_diskio_bytesread,user_cpu_us,system_cpu_us,resident_bytes:usage.ri_resident_size};}
export interface WindowMeasurement{wall_ms:number;user_cpu_us:bigint|null;system_cpu_us:bigint|null;disk_read_bytes:bigint|null;disk_written_bytes:bigint|null;resident_before_bytes:bigint|null;resident_after_bytes:bigint|null;resident_sampled_peak_bytes:bigint|null;}
const maximum=(a:bigint|null,b:bigint|null):bigint|null=>a!==null&&b!==null?(a>b?a:b):null;
export class Window{
 private readonly started=process.hrtime.bigint();private readonly before=processSample();private peak=this.before.resident_bytes;
 static start():Window{return new Window();}
 mark():void{this.peak=maximum(this.peak,processSample().resident_bytes);}
 finish():WindowMeasurement{const end=processSample();this.peak=maximum(this.peak,end.resident_bytes);const delta=(a:bigint|null,b:bigint|null):bigint|null=>a!==null&&b!==null?(b>a?b-a:0n):null;return{wall_ms:Number(process.hrtime.bigint()-this.started)/1e6,user_cpu_us:delta(this.before.user_cpu_us,end.user_cpu_us),system_cpu_us:delta(this.before.system_cpu_us,end.system_cpu_us),disk_read_bytes:delta(this.before.disk_read_bytes,end.disk_read_bytes),disk_written_bytes:delta(this.before.disk_written_bytes,end.disk_written_bytes),resident_before_bytes:this.before.resident_bytes,resident_after_bytes:end.resident_bytes,resident_sampled_peak_bytes:this.peak};}
}
export class FileOccupancy{
 constructor(readonly sql_bytes:bigint,readonly wal_bytes:bigint,readonly log_bytes:bigint){}
 static async sample(root:string):Promise<FileOccupancy>{return new FileOccupancy(await length(path.join(root,'fixture.sqlite3')),await length(path.join(root,'fixture.sqlite3-wal')),await directoryBytes(path.join(root,'data-log')));}
 max(other:FileOccupancy):FileOccupancy{return new FileOccupancy(this.sql_bytes>other.sql_bytes?this.sql_bytes:other.sql_bytes,this.wal_bytes>other.wal_bytes?this.wal_bytes:other.wal_bytes,this.log_bytes>other.log_bytes?this.log_bytes:other.log_bytes);}
}
async function length(file:string):Promise<bigint>{try{return(await stat(file,{bigint:true})).size;}catch{return 0n;}}
async function directoryBytes(root:string):Promise<bigint>{let entries;try{entries=await readdir(root);}catch{return 0n;}let total=0n;for(const entry of entries){const file=path.join(root,entry);total+=(await stat(file)).isDirectory()?await directoryBytes(file):await length(file);}return total;}
export function percentile(values:readonly bigint[],percent:number):bigint{const sorted=[...values].sort((a,b)=>a<b?-1:a>b?1:0);return sorted[Math.max(0,Math.ceil(sorted.length*percent/100)-1)];}
