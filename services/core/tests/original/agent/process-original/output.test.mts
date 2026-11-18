// Original process/output.rs complete inline Cartesian chunk/capacity test.
import test from 'node:test';import assert from 'node:assert/strict';
import {HeadTailBuffer} from '../../../../src/agent/process/output.mts';
test('preserves_prefix_suffix_and_exact_omissions_across_chunk_boundaries',()=>{
  const data=Uint8Array.from({length:1025},(_,index)=>index%256);
  for(const capacity of [0,1,2,3,16,1024,1025,2048])for(const chunkSize of [1,3,32,1025]) {
    const buffer=new HeadTailBuffer(capacity);buffer.push(new Uint8Array());
    for(let index=0;index<data.length;index+=chunkSize)buffer.push(data.subarray(index,index+chunkSize));
    const output=buffer.finish();assert.deepEqual(Buffer.from(output.head),Buffer.from(data.subarray(0,Math.min(Math.floor(capacity/2),data.length))));
    assert.equal(output.head.length+output.tail.length,Math.min(capacity,data.length));
    assert.deepEqual(Buffer.from(output.tail),Buffer.from(data.subarray(data.length-output.tail.length)));
    assert.equal(output.omittedBytes,BigInt(Math.max(0,data.length-capacity)));
  }
});
