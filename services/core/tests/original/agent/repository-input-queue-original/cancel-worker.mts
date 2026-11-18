// Original racing cancellation's actual second thread and independent connection.
import {workerData,parentPort} from 'node:worker_threads';import sqlite3 from '@appthreat/sqlite3';import {randomUUID} from 'node:crypto';
import {cancelPreviewChecked} from '../../../../src/agent/repository/input-queue.mts';
const{path,scope,inputId,preview,barrier}=workerData as {path:string;scope:string;inputId:string;preview:string;barrier:SharedArrayBuffer},db=await sqlite3.open(path),state=new Int32Array(barrier);
try{await db.exec('pragma busy_timeout=5000');if(Atomics.add(state,0,1)+1===2)Atomics.notify(state,0);else while(Atomics.load(state,0)<2)Atomics.wait(state,0,1);try{await cancelPreviewChecked(db,scope,randomUUID(),2n,inputId,preview,async()=>{});parentPort!.postMessage(true);}catch{parentPort!.postMessage(false);}}finally{await db.close();}
