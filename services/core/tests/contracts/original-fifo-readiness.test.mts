import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fstatSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {setImmediate} from 'node:timers/promises';
import {TempDir} from '../original/runtime-plugins/general-original/fixture.mts';
import {fifo,FifoClosed,type OriginalFifoFile} from '../original/runtime-plugins/literature-trace/service-fifo-node.mts';
import {Gate} from '../original/runtime-plugins/literature-trace/service-doi-original-gate.mts';
import {deadline,waitOwned} from '../../src/runtime-plugins/native/owned-task.mts';
const unix={skip:process.platform!=='darwin'&&process.platform!=='linux'};
const timeout=<T,>(pending:Promise<T>)=>deadline(4000,signal=>waitOwned(pending,signal));
const flags={read:true,write:true,nonblocking:true} as const;
function closed(fd:number){assert.throws(()=>fstatSync(fd),cause=>cause instanceof Error&&'code'in cause&&cause.code==='EBADF');}

test('empty FIFO readiness yields Node and close drains its actual native wait',unix,async()=>{
  await using directory=await TempDir.new();const filename=path.join(directory.path,'empty');fifo.mkfifo(filename,0o600);const file=fifo.open(filename,flags);
  const pending=file.readable(),rejected=assert.rejects(pending,cause=>cause instanceof FifoClosed);
  await setImmediate();assert.throws(()=>file[Symbol.dispose](),/wait_still_owned/u);fstatSync(file.fd);
  await timeout(file[Symbol.asyncDispose]());await rejected;closed(file.fd);assert.throws(()=>file.readExact(new Uint8Array(1)),FifoClosed);
});

test('readiness uses actual FIFO bytes and a stale observation returns WouldBlock',unix,async()=>{
  await using directory=await TempDir.new();const filename=path.join(directory.path,'bytes');fifo.mkfifo(filename,0o600);await using file=fifo.open(filename,flags);
  file.writeAll(Uint8Array.of(0x65));const ready=await timeout(file.readable()),marker=new Uint8Array(1);
  assert.deepEqual(ready.tryIO(file=>file.readExact(marker)),{kind:'complete',value:undefined});assert.deepEqual(marker,Uint8Array.of(0x65));
  assert.deepEqual(ready.tryIO(file=>file.readExact(marker)),{kind:'wouldBlock'});const failure=new Error('synthetic read failure');assert.throws(()=>ready.tryIO(()=>{throw failure;}),cause=>cause===failure);
});

test('all enrolled FIFO observers stop before the physical descriptor can be reused',unix,async()=>{
  await using directory=await TempDir.new();const filename=path.join(directory.path,'shared');fifo.mkfifo(filename,0o600);const file=fifo.open(filename,flags);
  const first=assert.rejects(file.readable(),cause=>cause instanceof FifoClosed),second=assert.rejects(file.readable(),cause=>cause instanceof FifoClosed);
  const closing=file[Symbol.asyncDispose]();assert.equal(file[Symbol.asyncDispose](),closing);await timeout(closing);await Promise.all([first,second]);closed(file.fd);
  await using next=fifo.open(filename,flags);next.writeAll(Uint8Array.of(0x65));const ready=await timeout(next.readable()),marker=new Uint8Array(1);assert.equal(ready.tryIO(file=>file.readExact(marker)).kind,'complete');assert.equal(marker[0],0x65);
});

test('original Gate exchanges entered and release bytes with a real shell child',unix,async()=>{
  await using directory=await TempDir.new();await using gate=Gate.create(directory.path,fifo);
  const child=spawn('/bin/sh',['-c','printf e > "$1"; IFS= read -r line < "$2"; printf "%s" "$line"','original-fifo',path.join(directory.path,'entered'),path.join(directory.path,'release')],{stdio:['ignore','pipe','pipe']});
  const output:Buffer[]=[];child.stdout.on('data',(bytes:Buffer)=>output.push(bytes));const exited=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  try{await timeout(gate.entered());gate.release();assert.equal(await timeout(exited),0);assert.equal(Buffer.concat(output).toString(),'go');}
  finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await exited;}}
});

test('partial Gate construction closes the descriptor already opened by its owner',unix,async()=>{
  await using directory=await TempDir.new();let owned:OriginalFifoFile|undefined;const failure=new Error('synthetic second open failure');
  const platform={...fifo,open(filename:string,options:typeof flags){if(owned!==undefined)throw failure;return owned=fifo.open(filename,options);}};
  assert.throws(()=>Gate.create(directory.path,platform),cause=>cause===failure);assert.ok(owned);closed(owned.fd);
});

test('FIFO startup refuses an existing path and unsupported open flags',unix,async()=>{
  await using directory=await TempDir.new();const filename=path.join(directory.path,'existing');fifo.mkfifo(filename,0o600);assert.throws(()=>fifo.mkfifo(filename,0o600),/create_failed/u);
  assert.throws(()=>Reflect.apply(fifo.open,undefined,[filename,{read:true,write:true,nonblocking:false}]),/open_flags/u);
});
