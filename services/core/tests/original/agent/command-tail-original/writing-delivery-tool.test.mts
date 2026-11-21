import {borrowMutable} from '../model-contracts-original/fixture.mts';
/** Both original writing_delivery_tool.rs tests, using actual delivery events and the original guard/channel. */
import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {DeliveryTools,OneShot,PendingGuard,RequestSerde,type Request,type ResultInput} from '../../../../src/agent/writing-delivery-tool.mts';import {Scope,Confirmation} from '../../../../src/agent/writing-workspace-commands.mts';
import {RuntimeEvents} from '../../../../src/runtime-events.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
function request():Request{const scope=new Scope(randomUUID(),randomUUID(),randomUUID(),randomUUID()),turnId=randomUUID();return{requestId:randomUUID(),turnId,scope,binding:new Confirmation(scope,turnId,randomUUID(),'a'.repeat(64))};}
test('scope_bound_receipt_cannot_be_retargeted_or_consumed_twice',async()=>{
 const observed=new OneShot<Request>();
 await using tools=DeliveryTools.forEvents(new RuntimeEvents((name,payload)=>{assert.equal(name,'research-writing-file-delivery');observed.send(RequestSerde.decode(encodeJsonValue(payload)));}));
 const input=request(),channel=new OneShot<ResultInput>();
 const forwarding=tools.deliver(input.scope,input.turnId,input.binding).then(value=>{channel.send(value);},()=>channel.close());
 const published=await observed.receive(30000);assert.equal(published.kind,'received');if(published.kind!=='received')assert.fail('original delivery event missing');const selected=published.value;
 const changed=RequestSerde.decode(RequestSerde.encode(selected));borrowMutable(changed.scope).manuscriptId=randomUUID();assert.throws(()=>tools.report({request:changed,complete:true,message:''}));const wrongLease=RequestSerde.decode(RequestSerde.encode(selected));borrowMutable(wrongLease.binding).leaseId=randomUUID();assert.throws(()=>tools.report({request:wrongLease,complete:true,message:''}));tools.report({request:RequestSerde.decode(RequestSerde.encode(selected)),complete:false,message:'save failed'});const received=await channel.receive(30000);await forwarding;assert.equal(received.kind,'received');if(received.kind!=='received')assert.fail('original receiver closed');assert.equal(received.value.complete,false);assert.throws(()=>tools.report({request:selected,complete:true,message:''}));
});
test('cancellation_removes_only_the_waiter',()=>{const selected=request(),channel=new OneShot<ResultInput>(),pending=new Map([[selected.requestId,{request:RequestSerde.decode(RequestSerde.encode(selected)),sender:channel}]]);const guard=new PendingGuard(pending,selected.requestId,channel);guard[Symbol.dispose]();assert.equal(pending.size,0);});
