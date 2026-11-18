/** Original benchmark/runtime_metrics.rs: no global/path registry or owner retention. */
import assert from 'node:assert/strict';import test from 'node:test';
import{CodecCounters,LogIoCounters,type CodecSnapshot,type LogIoSnapshot}from'@research-assistant/data-runtime';
import{logged,type Mode}from'./benchmark-scenario.mts';
export interface EngineIo{write_attempts:bigint;reported_write_bytes:bigint;write_errors:bigint;sync_attempts:bigint;sync_errors:bigint;}
export const emptyIo=():EngineIo=>({write_attempts:0n,reported_write_bytes:0n,write_errors:0n,sync_attempts:0n,sync_errors:0n});
function from(value:LogIoSnapshot):EngineIo{return{write_attempts:value.writeCalls,reported_write_bytes:value.writeBytes,write_errors:value.writeErrors,sync_attempts:value.syncCalls,sync_errors:value.syncErrors};}
function subtract(after:bigint,before:bigint,message:string):bigint{assert.ok(after>=before,message);return after-before;}
export function since(after:EngineIo,before:EngineIo):EngineIo{return{write_attempts:subtract(after.write_attempts,before.write_attempts,'one per-log counter never resets'),reported_write_bytes:subtract(after.reported_write_bytes,before.reported_write_bytes,'one per-log counter never resets'),write_errors:subtract(after.write_errors,before.write_errors,'one per-log counter never resets'),sync_attempts:subtract(after.sync_attempts,before.sync_attempts,'one per-log counter never resets'),sync_errors:subtract(after.sync_errors,before.sync_errors,'one per-log counter never resets')};}
export class Observation{
 private readonly pair:readonly[LogIoCounters,CodecCounters]|null;
 constructor(mode:Mode){this.pair=logged(mode)?[new LogIoCounters(),new CodecCounters()]:null;}
 counters():LogIoCounters|null{return this.pair?.[0]??null;}
 codecCounters():CodecCounters|null{return this.pair?.[1]??null;}
 snapshot():EngineIo|null{return this.pair?from(this.pair[0].snapshot()):null;}
 delta(before:EngineIo|null):EngineIo|null{const after=this.snapshot();return after!==null&&before!==null?since(after,before):null;}
 codecSnapshot():CodecSnapshot|null{return this.pair?.[1].snapshot()??null;}
 codecDelta(before:CodecSnapshot|null):CodecSnapshot|null{
  const after=this.codecSnapshot();if(after===null||before===null)return null;const diff=(a:bigint,b:bigint)=>subtract(a,b,'one codec observer never resets');
  return{commandEncodes:diff(after.commandEncodes,before.commandEncodes),commandEncodedBytes:diff(after.commandEncodedBytes,before.commandEncodedBytes),commandRoundTrips:diff(after.commandRoundTrips,before.commandRoundTrips),commandRoundTripBytes:diff(after.commandRoundTripBytes,before.commandRoundTripBytes),recordEncodes:diff(after.recordEncodes,before.recordEncodes),recordEncodedBytes:diff(after.recordEncodedBytes,before.recordEncodedBytes),recordDecodes:diff(after.recordDecodes,before.recordDecodes),recordDecodedBytes:diff(after.recordDecodedBytes,before.recordDecodedBytes),fingerprints:diff(after.fingerprints,before.fingerprints),fingerprintBytes:diff(after.fingerprintBytes,before.fingerprintBytes)};
 }
}
test('independent_log_observers_start_empty_and_delta_does_not_convert_absence_to_zero',()=>{
 const legacy=new Observation('legacy_full');assert.equal(legacy.snapshot(),null);assert.equal(legacy.delta(null),null);assert.equal(legacy.codecSnapshot(),null);assert.equal(legacy.codecDelta(null),null);
 const one=new Observation('auto_process'),two=new Observation('auto_device');assert.deepEqual(one.snapshot(),emptyIo());assert.deepEqual(two.snapshot(),emptyIo());assert.deepEqual(one.delta(one.snapshot()),emptyIo());assert.deepEqual(one.codecSnapshot(),new CodecCounters().snapshot());assert.deepEqual(two.codecSnapshot(),new CodecCounters().snapshot());assert.deepEqual(one.codecDelta(one.codecSnapshot()),new CodecCounters().snapshot());
 assert.deepEqual(since({write_attempts:7n,reported_write_bytes:31n,write_errors:2n,sync_attempts:8n,sync_errors:3n},{write_attempts:2n,reported_write_bytes:10n,write_errors:1n,sync_attempts:3n,sync_errors:1n}),{write_attempts:5n,reported_write_bytes:21n,write_errors:1n,sync_attempts:5n,sync_errors:2n});
});
