// Original input_queue tests: real historical SQL and unique checked producer.
import assert from 'node:assert/strict';
import type {QueueEdit,QueuedInput,InputQueue} from '@research-assistant/agent-core/input-queue';
import type {SubmissionInput} from '@research-assistant/agent-core/submission';
import * as queue from '../../../../src/agent/repository/input-queue.mts';
import {createConversation} from '../../../../src/agent/repository/journal.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {id,migrateThrough} from '../repository-context-windows-original/fixture.mts';
export * from '../repository-canonical-history-original/fixture.mts';
export {queue};export type {Connection,QueueEdit,QueuedInput,InputQueue,SubmissionInput};
export const authorize=async()=>{};
export async function setup(db:Connection){await migrateThrough(db,94);const scope=id();await createConversation(db,scope,'queue fixture');return scope;}
export const input=(text='synthetic input'):QueuedInput=>({userInput:[],origin:null,id:id(),text});
export const read=(db:Connection,scope:string)=>queue.readChecked(db,scope,authorize);
export const apply=(db:Connection,scope:string,request:string,revision:bigint,edit:QueueEdit)=>queue.applyChecked(db,scope,request,revision,edit,authorize);
export const queueError=(code:string)=>(error:unknown)=>error instanceof queue.QueueStorageError&&error.kind==='Queue'&&error.queueError?.code===code;
export function equalQueue(actual:InputQueue,expected:InputQueue):void{assert.equal(actual.equals(expected),true);}
export const model=()=>({providerId:'fixture',modelId:'model',revision:null});
export const submission=(text='synthetic input'):SubmissionInput=>({remoteCompactionV2:null,text,model:model(),userInput:[],skillInstructions:[],instructions:[],instructionConfigs:[],skills:[],reasoningEffort:null,serviceTier:null,context:[]});
