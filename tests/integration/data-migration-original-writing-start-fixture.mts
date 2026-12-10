// Original writing_start_status/tests.rs intent/cause/append/changes helpers.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {EventPayload,TaskKind} from '@research-assistant/agent-core/protocol';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {Intent} from '../../services/core/src/agent/repository/workspace-start-inspection.mts';
import type {WorkspaceStartInspection} from '../../services/core/src/data-interface/sql-immediate/workspace-start-status.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import type {WritingPreparationFixture} from './data-migration-original-writing-prepare-fixture.mts';
import {totalChanges} from './data-migration-original-journal-recovery-fixture.mts';
export function startIntent(f:WritingPreparationFixture,record:SubmissionRecord):Intent{return {conversation_id:record.conversation_id,manuscript_id:f.intent.manuscript(),request_id:record.request_id,context_snapshot_id:record.context_snapshot_id,model:structuredClone(record.input.model),compact_revision:f.intent.compactRevision};}
export function startCause(value:WorkspaceStartInspection){assert.equal(value.kind,'unconfirmed');assert.equal(value.detail.phase,'writing-start-status');return value.detail.safeCause;}
export function changes(f:WritingPreparationFixture){return f.db.raw.run(totalChanges);}
export async function appendStart(f:WritingPreparationFixture,record:SubmissionRecord,kind:TaskKind,user:boolean,pending:boolean){const count=await f.db.raw.run(async sql=>BigInt(String(Object.values((await sql.get('select durable_count from agent_conversations where id=?1',record.conversation_id))!)[0]))),payloads:EventPayload[]=[{type:'turnStarted',turnId:record.turn_id,contextSnapshotId:record.context_snapshot_id,model:record.input.model,taskKind:kind}];if(user){const itemId=randomUUID();payloads.push({type:'itemStarted',turnId:record.turn_id,itemId,kind:{type:'userMessage'}},{type:'textDelta',turnId:record.turn_id,itemId,text:record.input.text},{type:'itemCompleted',turnId:record.turn_id,itemId});}payloads.push({type:'turnFinished',turnId:record.turn_id,outcome:'completed'});const events=payloads.map((payload,index)=>AgentEvent.new(record.conversation_id,count+BigInt(index)+1n,0n,record.request_id,payload));await f.db.write(JournalCommand.new(record.conversation_id,randomUUID(),count,events,null,1790000000000n),{});if(!pending)await f.db.materialize();}
