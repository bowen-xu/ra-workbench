// Scope checks remain inside shared queue transactions, including idempotent retries.
import {checkBinding,WritingSubmissionError,type WritingSubmissionService} from '../writing-submission.mts';
import * as inputQueue from '../repository/input-queue.mts';
import {QueueError} from '@research-assistant/agent-core/input-queue';
import type {Connection} from '../../storage/connection.mts';
import type {QueueEditIntent} from '../../data-interface/sql-immediate/queue-edit/types.mts';
import {QueueEditFailure} from '../../data-interface/sql-immediate/queue-edit/types.mts';
import {workerFailure} from '../queue-contract.mts';
export async function readInputQueue(self:WritingSubmissionService,manuscript:string,conversation:string){try{return await self.workerRetention.spawn(async()=>{let db;try{db=await self.store.connection();}catch{throw new inputQueue.Error('Storage');}try{return await inputQueue.readChecked(db.raw,conversation,db=>binding(db,conversation,manuscript));}finally{await db.close();}});}catch(cause){if(cause instanceof inputQueue.Error)throw cause;throw new inputQueue.Error('Storage');}}
export async function editInputQueueIntent(self:WritingSubmissionService,intent:QueueEditIntent){if(['prepare','release','admitted'].includes(intent.edit.kind)||intent.scope.kind!=='manuscript')throw new QueueEditFailure('Domain',new inputQueue.Error(new QueueError('Invalid')));const database=self.store.sharedAgentConnection();try{const outcome=await self.workerRetention.spawn(()=>database.editInputQueue(intent));return outcome.intoQueue();}catch(cause){if(cause instanceof QueueEditFailure)throw cause;throw workerFailure(intent);}}
export async function readInputQueueEditStatus(self:WritingSubmissionService,intent:QueueEditIntent){const database=self.store.sharedAgentConnection();try{return await self.workerRetention.spawn(()=>database.inputQueueEditStatus(intent));}catch(cause){if(cause instanceof QueueEditFailure)throw cause;throw workerFailure(intent);}}
async function binding(db:Connection,conversation:string,manuscript:string){try{await checkBinding(db,conversation,manuscript);}catch(cause){throw new inputQueue.Error(cause instanceof WritingSubmissionError&&cause.kind==='Unbound'?'Closed':'Storage');}}
