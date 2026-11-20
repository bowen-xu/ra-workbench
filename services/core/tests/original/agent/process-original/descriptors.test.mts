// Original process/pipe/descriptor_tests.rs three complete real-FD boundary tests.
import test from 'node:test';import assert from 'node:assert/strict';
import {writeFileSync,openSync,closeSync} from 'node:fs';import {join} from 'node:path';
import {PipeProcess,ProcessError} from '../../../../src/agent/process.mts';
import {DescriptorPlan} from '../../../../src/agent/process/descriptors.mts';
import {posix,closeFd,readFd,writeFd} from '../../../../src/agent/process/posix.mts';
import {temporary,unix} from './fixture.mts';import {inheritable,ordinaryCommand,output,socketPair,setReadTimeout} from './descriptor-fixture.mts';
test('inherited_file_is_closed_only_in_child_and_spawn_error_channel_survives',{skip:!unix},async t=>{
  const root=temporary(t),path=join(root,'fixture');writeFileSync(path,'fixture-owned');const file=openSync(path,'r'),duplicate=inheritable(file,512);
  try{const fdPath=`/dev/fd/${duplicate}`,control=await ordinaryCommand('/bin/cat',[fdPath]);assert.equal(control.status.code,0);assert.deepEqual(control.stdout,Buffer.from('fixture-owned'));
    const [value,input]=PipeProcess.spawn({program:'/bin/cat',arguments:[fdPath],directory:root,environment:new Map()});input.close();
    assert.equal((await output(value)).length,0);assert.notEqual(value.exit()?.code,0);assert.equal(posix().fcntl(duplicate,1),0);
    assert.throws(()=>PipeProcess.spawn({program:join(root,'missing-program'),arguments:[],directory:root,environment:new Map()}),
      (error:unknown)=>error instanceof ProcessError&&error.kind==='Io'&&error.ioKind==='NotFound');
  }finally{closeFd(duplicate);closeSync(file);}
});
test('inherited_socket_is_unavailable_to_child_but_parent_can_still_use_it',{skip:!unix},async t=>{
  const [socket,peer]=socketPair(),duplicate=inheritable(socket,1024),root=temporary(t);
  try{const [value,input]=PipeProcess.spawn({program:'/bin/sh',arguments:['-c',`printf leaked >&${duplicate}`],directory:root,environment:new Map()});input.close();
    await output(value);assert.notEqual(value.exit()?.code,0);
    setReadTimeout(peer,1000);assert.equal(writeFd(socket,Buffer.from('parent')),6);
    const data=Buffer.alloc(6);let offset=0;while(offset<6){const count=readFd(peer,data.subarray(offset));assert.ok(count!==null&&count>0);offset+=count;}
    assert.deepEqual(data,Buffer.from('parent'));assert.equal(posix().fcntl(duplicate,1),0);
  }finally{closeFd(duplicate);closeFd(socket);closeFd(peer);}
});
test('descriptor_opened_after_preparation_is_also_marked_for_exec',{skip:!unix},async t=>{
  const plan=DescriptorPlan.prepare(),root=temporary(t),path=join(root,'late-fixture');writeFileSync(path,'must-not-leak');
  const file=openSync(path,'r'),late=inheritable(file,4096);
  try{const result=await ordinaryCommand('/bin/cat',[`/dev/fd/${late}`],plan);assert.notEqual(result.status.code,0);assert.equal(result.stdout.length,0);assert.equal(posix().fcntl(late,1),0);}
  finally{closeFd(late);closeSync(file);}
});
