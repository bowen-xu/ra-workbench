// Real concurrent connection/thread from concurrent_installation_admits_only_one_window_for_the_same_parent.
import {workerData,parentPort} from 'node:worker_threads';import sqlite3 from '@appthreat/sqlite3';
import {install,type ContextCheckpoint} from '../../../../src/agent/repository/context-windows.mts';
const {path,candidate,barrier}=workerData as {path:string;candidate:ContextCheckpoint;barrier:SharedArrayBuffer},state=new Int32Array(barrier),db=await sqlite3.open(path);
try{await db.exec('pragma foreign_keys = on;');await db.exec('pragma busy_timeout=5000');if(Atomics.add(state,0,1)+1===2)Atomics.notify(state,0);else while(Atomics.load(state,0)<2)Atomics.wait(state,0,1);try{parentPort!.postMessage({ok:true,value:await install(db,candidate)});}catch(error){parentPort!.postMessage({ok:false,code:error instanceof Error&&'code'in error?error.code:null});}}finally{await db.close();}
