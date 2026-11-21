// Original SystemTime::now wall clock. Keep file mtime comparisons at native precision.
import koffi from 'koffi';
import {endianness} from 'node:os';
interface Clock {readonly library:ReturnType<typeof koffi.load>;read():bigint}
let clock:Clock|undefined;
function loadClock():Clock {
 if(process.arch!=='x64'&&process.arch!=='arm64')throw new Error('system_time_platform_unavailable');
 if(process.platform==='win32'){
  const library=koffi.load('kernel32.dll'),read=library.func('void __stdcall GetSystemTimePreciseAsFileTime(void *value)'),value=Buffer.alloc(8);
  return{library,read(){read(value);return(value.readBigUInt64LE()-116_444_736_000_000_000n)*100n;}};
 }
 if(process.platform!=='darwin'&&process.platform!=='linux')throw new Error('system_time_platform_unavailable');
 if(koffi.sizeof('long')!==8)throw new Error('system_time_abi_unavailable');
 const library=koffi.load(null),read=library.func('int clock_gettime(int clock_id, void *value)'),value=Buffer.alloc(16),little=endianness()==='LE';
 return{library,read(){const status:unknown=read(0,value);if(status!==0)throw new Error('system_time_unavailable');const seconds=little?value.readBigInt64LE(0):value.readBigInt64BE(0),nanoseconds=little?value.readBigInt64LE(8):value.readBigInt64BE(8);if(nanoseconds<0n||nanoseconds>=1_000_000_000n)throw new Error('system_time_invalid');return seconds*1_000_000_000n+nanoseconds;}};
}
export function unixNanoseconds():bigint{clock??=loadClock();return clock.read();}
