import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import type {QueueFixture} from './data-migration-original-queue-edit-fixture.mts';
export async function acceptPending(f:QueueFixture){const c=f.intent.conversationId,r=randomUUID(),turn=randomUUID(),payloads:EventPayload[]=[{type:'turnStarted',turnId:turn,contextSnapshotId:randomUUID(),model:{providerId:'synthetic',modelId:'pending',revision:null},taskKind:'regular'},{type:'turnFinished',turnId:turn,outcome:'completed'}],events=payloads.map((payload,i)=>AgentEvent.new(c,BigInt(i+1),0n,r,payload));assert.equal((await f.db.write(JournalCommand.new(c,randomUUID(),0n,events,null,1790000000000n),{})).position,1n);}
