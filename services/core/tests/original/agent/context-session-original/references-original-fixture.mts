/** Complete references/tests.rs fixture/mention/group and original cfg(test)::resolve body. */
import path from 'node:path';
import type {TestContext} from 'node:test';
import {parse as parseUuid} from 'uuid';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import type {ContextText} from '@research-assistant/agent-core/submission';
import {createPageWithLinkIn} from '../../../../src/notes/index.mts';
import {resolveWithContext} from '../../../../src/agent/context-session/references.mts';
import {MaterializationError} from '../../../../src/agent/context-session/sources.mts';
import {Error as ContextError} from '../../../../src/agent/context-session/error.mts';
import {database, AppStore, TempDir, type Connection, type Resource} from './fixture.mts';
import {SQL} from './references-original-resources.mts';
export async function fixture(t: TestContext) {
  const root = await TempDir.create(t), db = await database(t); await db.run(SQL['references/tests.rs'][0]!); await db.exec('BEGIN DEFERRED'); const ordinary = await createPageWithLinkIn(db, {title: '算法整理', parentPageId: null, parentBlockPosition: null}, {kind: 'paper', id: 'paper', labelSnapshot: 'paper'}, null), foreign = await createPageWithLinkIn(db, {title: 'Other note', parentPageId: null, parentBlockPosition: null}, {kind: 'paper', id: 'other', labelSnapshot: 'other'}, null); await db.exec('COMMIT'); parseUuid(ordinary); parseUuid(foreign); return {root, store: await AppStore.forTest(db, path.join(root.path, 'objects')), page: ordinary, foreign};
}
export function mention(page: string): UserInput[] {return [{type: 'mention', name: '算法整理', target: {kind: 'file', sourceId: 'context:' + Buffer.from(encodeCanonicalJsonValue({kind: 'note', resourceId: page})).toString(), resourceId: page, sourceUrl: null, revision: 'current'}}];}
export function group(ceiling: 'readOnly' | 'readWrite', excluded: string[], dynamic: boolean): Resource {return {kind: 'paperGroup', resourceId: 'paper', newMemberAccess: dynamic ? 'readWrite' : null, groupAccess: ceiling, parts: [{resource: {kind: 'paperNotes', resourceId: 'paper', excludedNoteIds: excluded}, label: '阅读笔记', selected: true, access: 'readWrite'}]};}
export async function resolve(db: Connection, store: AppStore, input: UserInput[], context: readonly ContextText[]): Promise<void> {
  try {await resolveWithContext(db, store, input, context, null);} catch (cause) {if (!(cause instanceof MaterializationError)) throw cause; switch (cause.kind) {case 'Source': throw cause.original; case 'Writing': throw new ContextError('SourceUnavailable');}}
}
