import type {EventPayload} from '@research-assistant/agent-core/protocol';
// Original submission/tests.rs receipt helpers and exact ToolCall/receipt/result event sequence.
import {setup,id} from './submission-fixture.mts';export {setup,finish,owned,crashStore,withSql,id,recovery} from './submission-fixture.mts';export {fixed,temporary,open,migrate} from '../repository-catalog-original/fixture.mts';
export const RECEIPT_CRASH_MARKER='.receipt-recovery-fixture';
export async function example(t,text:string){const f=await setup(text);t.after(()=>f.db.close());return f.record.input;}
export const effects=(turn:string,call:string,result:string,item=id()):EventPayload[]=>[{type:'itemAccepted',turnId:turn,itemId:item,kind:{type:'toolCall',callId:call,name:'effect',providerCallId:null,namespace:null},text:'{}',phase:null,source:null},{type:'toolReceiptPending',turnId:turn,callId:call},{type:'itemStarted',turnId:turn,itemId:result,kind:{type:'toolResult',callId:call,isError:false}},{type:'itemCompleted',turnId:turn,itemId:result}];
export const serviceRecovery=(error:unknown)=>typeof error==='object'&&error!==null&&'kind'in error&&error.kind==='Session'&&'original'in error&&error.original?.code==='RecoveryRequired';
