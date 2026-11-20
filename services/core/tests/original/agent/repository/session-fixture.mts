// Original repository/session_tests.rs and service/tests.rs setup, Workbench c54f796.
// Real production SQL/migrations/store; no in-memory replacement of the journal owner.
import {openFixtureConnection} from '../sqlite-fixture-owner.mts';
import {randomUUID} from 'node:crypto';
import {AgentEvent, type EventPayload} from '@research-assistant/agent-core/protocol';
import type {WriterLease} from '@research-assistant/agent-core/conversation';
import {SqliteConversationStore} from '../../../../src/agent/repository/index.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {Database} from '../../../../src/data-interface/database.mts';
import {migrateThrough} from '../../../../../../tests/integration/data-migration-original-fixture.mts';
export const uuid = (value: number): string => `00000000-0000-0000-0000-${value.toString(16).padStart(12, '0')}`;
export const lease = (id: string): WriterLease => ({conversation_id: id, writer_id: randomUUID()});
export const event = (id: string, seq: bigint, payload: EventPayload): AgentEvent => AgentEvent.new(id, seq, 0n, uuid(4), payload);
export const start = (id: string): AgentEvent => event(id, 1n, {type: 'turnStarted', taskKind: 'regular', turnId: uuid(2),
  contextSnapshotId: uuid(3), model: {providerId: 'fixture', modelId: 'fixture', revision: null}});
export const serviceStart = (id: string): AgentEvent => event(id, 1n, {type: 'turnStarted', taskKind: 'regular', turnId: uuid(2),
  contextSnapshotId: uuid(3), model: {providerId: 'test', modelId: 'test', revision: null}});
export async function repositorySetup() {
  const connection = await openFixtureConnection(); connection.configure('integerMode', 'mixed'); await migrateThrough(connection, 67);
  const database = Database.forCompatibilityFixture(connection);
  const store = new SqliteConversationStore<AgentEvent>(database, 'Session');
  return {connection, database, store, id: randomUUID(), close: async () => {if(connection.open)await connection.close();}};
}
export async function serviceSetup() {
  const fixture = await repositorySetup();
  // Original service fixture uses title Service and the same application-scoped owner.
  const store = new SqliteConversationStore<AgentEvent>(fixture.database, 'Service');
  return {...fixture, store, service: new AgentSessionService(store)};
}
