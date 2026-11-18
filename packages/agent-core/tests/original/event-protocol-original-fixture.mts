// Original tests/event_protocol.rs id/event/started helpers, c54f796. Real protocol owners only.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AgentEvent, ConversationProjection, decodeAgentEvent, encodeAgentEvent, type EventPayload} from '../../src/protocol/index.mts';
import {ConversationExport, ConversationExportSerde} from '../../src/conversation/export.mts';
import {uuid} from './projection-fixture.mts';
import {array} from './contracts-original-fixture.mts';
export {uuid as id};
export const testModel = () => ({providerId: 'test', modelId: 'test', revision: null});
export function event(seq: number | bigint, payload: EventPayload): AgentEvent {return AgentEvent.new(uuid(1), BigInt(seq), 0n, uuid(4), payload);}
export function started(): AgentEvent {return event(1, {type: 'turnStarted', taskKind: 'regular', turnId: uuid(2), contextSnapshotId: uuid(3), model: testModel()});}
export function initial(): ConversationProjection {const state = new ConversationProjection(uuid(1)); state.apply(started()); return state;}
export function apply(state: ConversationProjection, payload: EventPayload): void {state.apply(event(state.seq() + 1n, payload));}
export function turn(state: ConversationProjection) {const value = state.turn(uuid(2)); assert.ok(value !== undefined); return value;}
export function itemAt(state: ConversationProjection, value: number) {const item = turn(state).items.get(uuid(value)); assert.ok(item !== undefined); return item;}
export function attemptAt(state: ConversationProjection, value: number) {const attempt = turn(state).attempts.get(uuid(value)); assert.ok(attempt !== undefined); return attempt;}
export function exportFixture(state: ConversationProjection) {return ConversationExport.fromProjection({internal: false, id: state.conversationId(), title: 'fixture', archived: false, durable_count: state.seq(), created_at: 'time', updated_at: 'time'}, state);}
export function exportJson(state: ConversationProjection) {return decodeJsonValue(ConversationExportSerde.encode(exportFixture(state)));}
export function eventJson(value: AgentEvent) {return decodeJsonValue(encodeAgentEvent(value));}
export function roundTripEvent(value: AgentEvent): AgentEvent {return decodeAgentEvent(encodeAgentEvent(value));}
export function fixtureBytes(name: string): Buffer {return readFileSync(new URL(`../../../../tests/fixtures/${name}`, import.meta.url));}
export function fixtureEvents(name: string): AgentEvent[] {return array(decodeJsonValue(fixtureBytes(name))).map(value => decodeAgentEvent(encodeJsonValue(value)));}
