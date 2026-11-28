import type {DatabaseGuard} from '../../../../../src/data-interface/database.mts';
import {insertReadingFixture} from '../../../notes/context-fixture.mts';
import {withSqlGuard} from '../../../sqlite-guard.mts';
/** Complete original context_metadata/tests/fixture/data.rs. Real Core storage, Note and submission owners. */
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AppStore} from '../../../../../src/storage/app-store.mts';
import {AppStorePorts} from '../../../../../src/storage/ports.mts';
import {sources as coreSources} from '../../../../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../../../../src/runtime-events.mts';
import type {Connection} from '../../../../../src/storage/connection.mts';
import * as notes from '../../../../../src/notes/index.mts';
import {ensurePaperResources} from '../../../../../src/structured-resources.mts';
import * as resourceGrants from '../../../../../src/agent/context-session/resource-grants.mts';
import type {Resource} from '../../../../../src/agent/context-session/sources.mts';
import {insertIn} from '../../../../../src/agent/repository/submissions.mts';
import {SQL} from './resources.mts';
import {openNoteProjectionRuntime, type NodeNoteProjectionRuntime} from '../../../../../src/notes/catalog/node-runtime.mts';
export {AppStore};
export interface OpenedStore {readonly store: AppStore; readonly projection: NodeNoteProjectionRuntime}
export async function open(directory: string): Promise<OpenedStore> {
  const projection = await openNoteProjectionRuntime();
  try {
    const store = await AppStore.openWithPaths({dataDirectory: directory, agentConfigurationDirectory: path.join(directory, 'configuration')},
      AppStorePorts.withEvents(new RuntimeEvents(() => undefined), {...coreSources(), noteProjectionRuntime: projection}));
    return {store, projection};
  } catch (cause) {projection.close(); throw cause;}
}
export function withDb<T>(store: AppStore, action: (db: Connection) => T | Promise<T>): Promise<T> {return withSqlGuard(() => store.connection(), action);}
export function seed(store: AppStore, paper: string): Promise<readonly [string, string]> {
  return withDb(store, async db => {
    await db.run(SQL.data[0]!, [paper]); await db.run(SQL.data[1]!); await db.run(SQL.data[2]!, [paper]); await db.run(SQL.data[3]!, [paper]);
    const note = await insertReadingFixture(db, randomUUID(), 'Note Ω'); await db.run(SQL.data[4]!, [note, paper]);
    const portrait = (await ensurePaperResources(db, paper)).find(resource => resource.kind === 'portrait'); assert.ok(portrait);
    await db.run(SQL.data[5]!, [Buffer.from(encodeJsonValue({description: 'Portrait Ω'})).toString(), portrait.id]); return [note, portrait.id];
  });
}
export function submission(store: AppStore, resources: readonly Resource[]): Promise<SubmissionRecord> {
  return withDb(store, async db => {const id = randomUUID(); await db.run(SQL.data[6]!, [id]); await db.exec('BEGIN'); try {
    const context = await resourceGrants.grants(db, resources, null), input: SubmissionInput = {remoteCompactionV2: null, text: 'Read selected literature sources', userInput: [], skillInstructions: [], model: {providerId: 'fixture', modelId: 'fixture', revision: null}, reasoningEffort: null, serviceTier: null, context, instructions: [], instructionConfigs: [], skills: []};
    const record = await insertIn(db, id, randomUUID(), input); await db.exec('COMMIT'); return record;
  } catch (cause) {await db.exec('ROLLBACK'); throw cause;}});
}
export function budgetNotes(store: AppStore, first: string): Promise<string> {
  return withDb(store, async db => {const second = await insertReadingFixture(db, randomUUID(), 'Budget fixture'); await db.run(SQL.data[7]!, [second]);
    // Each original Note remains within its own limits; the two confirmed views exceed the shared search budget.
    const text = 'x'.repeat(1_500_000), content = Buffer.from(encodeJsonValue({kind: 'inline', items: [{type: 'text', text, styles: []}]})).toString();
    for (const page of [first, second]) {await db.run(SQL.data[8]!, [content, text, page]); for (const position of [1n, 2n]) await db.run(SQL.data[9]!, [randomUUID(), page, position, content, text]);} return second;
  });
}

/** Retain the same Core admission guard when the original caller needs recovery fencing. */
export async function withDbGuard<T>(store:AppStore,action:(guard:DatabaseGuard)=>T|Promise<T>):Promise<T>{await using guard=await store.connection();return await action(guard);}
