// Original spawn_blocking waitid(WEXITED | WNOWAIT). Observe only; the actual owner reaps.
import assert from 'node:assert/strict';
import {parentPort,workerData} from 'node:worker_threads';
import koffi from 'koffi';

if(process.platform!=='darwin'||parentPort===null)throw new Error('ORIGINAL_WAITID_PLATFORM_INVALID');
const pid:unknown=workerData;
assert.ok(typeof pid==='number'&&Number.isInteger(pid)&&pid>1&&pid<=2147483647);
// Darwin SDK sys/{signal,wait}.h: idtype_t P_PID=1, WEXITED=4, WNOWAIT=32.
// Full native siginfo_t layout; Koffi supplies ABI alignment and field offsets.
const sigval=koffi.union({sival_int:'int',sival_ptr:'void *'});
const siginfo=koffi.struct({si_signo:'int',si_errno:'int',si_code:'int',si_pid:'int',si_uid:'unsigned int',
  si_status:'int',si_addr:'void *',si_value:sigval,si_band:'long',__pad:koffi.array('unsigned long',7)});
const storage=Buffer.alloc(koffi.sizeof(siginfo));
const library=koffi.load('/usr/lib/libSystem.B.dylib');
const waitid=library.func('int waitid(int type, unsigned int pid, void *info, int options)');
const result:number=waitid(1,pid,storage,4|32),errno=koffi.errno();
const field=(name:string):unknown=>koffi.decode(storage,koffi.offsetof(siginfo,name),'int');
parentPort.postMessage({result,errno,code:field('si_code'),pid:field('si_pid'),status:field('si_status')});
