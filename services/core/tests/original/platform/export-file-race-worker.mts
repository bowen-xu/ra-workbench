// Original export_file.rs scoped spawn closure: barrier, byte buffer and actual write owner.
import {workerData,parentPort} from 'node:worker_threads';import {writeNewFile} from '../../../src/export-file.mts';
const data:{byte:number;destination:string;barrier:SharedArrayBuffer}=workerData,state=new Int32Array(data.barrier);
if(Atomics.add(state,0,1)+1===4){Atomics.store(state,1,1);Atomics.notify(state,1);}else while(Atomics.load(state,1)===0)Atomics.wait(state,1,0);
let result:{byte:number;ok:true}|{byte:number;ok:false;code:unknown};try{await writeNewFile(data.destination,new Uint8Array(4096).fill(data.byte));result={byte:data.byte,ok:true};}catch(cause){result={byte:data.byte,ok:false,code:typeof cause==='object'&&cause!==null&&'code'in cause?cause.code:undefined};}parentPort?.postMessage(result);
