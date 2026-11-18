// Original ProcessSpec Vec<OsString> -> Command args and std Command NUL rejection.
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm,access} from 'node:fs/promises';
import {join} from 'node:path';
import {ProcessError,type ProcessSpec} from '../../src/agent/process.mts';
import {ProcessSession} from '../../src/agent/process/session.mts';
const limits={retainedBytes:1024,executionTimeout:5000,drainTimeout:2000};
const invalid=(error:unknown)=>error instanceof ProcessError&&error.kind==='Io'&&error.ioKind==='InvalidInput';
test('a real child returns non-UTF8 argv bytes exactly without replacement or truncation',{timeout:6000},async()=>{
  const bytes=Buffer.from([0x61,0xff,0xfe,0xc0,0x62]),session=ProcessSession.spawn({program:'/usr/bin/printf',arguments:[new Uint8Array(Buffer.from('%s')),bytes],directory:process.cwd(),environment:new Map()},limits);
  try {const outcome=await session.finish();assert.equal(outcome.reason,'completed');assert.equal(outcome.exit?.code,0);assert.equal(outcome.drained,true);assert.deepEqual(Buffer.concat([outcome.stdout.head,outcome.stdout.tail]),bytes);assert.equal(outcome.stdout.omittedBytes,0n);assert.equal(session.safelyFinished(),true);}finally{await session.shutdown();}
});
test('interior NUL in strings or byte argv is rejected before a real side-effecting child can start',{timeout:6000},async()=>{
  const root=await mkdtemp(join(process.cwd(),'.tmp/process-argv-')),marker=join(root,'must-not-exist');
  try {for(const argument of ['bad\0suffix',Buffer.from([0x62,0x61,0x64,0,0x78]),new Uint8Array([0,0xff])]){let unexpected:ProcessSession|undefined;try{assert.throws(()=>{unexpected=ProcessSession.spawn({program:'/usr/bin/touch',arguments:[marker,argument],directory:root,environment:new Map()},limits);},invalid);}finally{if(unexpected)await unexpected.shutdown();}await assert.rejects(access(marker),{code:'ENOENT'});}}
  finally{await rm(root,{recursive:true,force:true});}
});
test('program, cwd, and environment C strings retain original invalid-input rejection before exec',async()=>{
  const base:ProcessSpec={program:'/bin/cat',arguments:[],directory:process.cwd(),environment:new Map()};
  for(const spec of [{...base,program:'/bin/cat\0other'},{...base,directory:process.cwd()+'\0other'},{...base,environment:new Map([['BAD\0KEY','value']])},{...base,environment:new Map([['BAD=KEY','value']])},{...base,environment:new Map([['KEY','bad\0value']])}]){let unexpected:ProcessSession|undefined;try{assert.throws(()=>{unexpected=ProcessSession.spawn(spec,limits);},invalid);}finally{if(unexpected)await unexpected.shutdown();}}
});
