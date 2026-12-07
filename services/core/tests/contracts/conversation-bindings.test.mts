import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {READ_CONVERSATION_BINDINGS} from '../../src/agent/conversation-bindings.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {AppStore} from '../../src/storage/index.mts';
import {closeDatabase} from '../original/agent/catalog-child-original/sql-fixture.mts';
import {openDatabase, openManaged, temporary} from '../original/agent/command-tail-original/sql-fixture.mts';
import {populateDatabase} from '../original/agent/command-tail-original/reading-submission-fixture.mts';

const kind = 'specimen:v2', key = 'a'.repeat(64), otherKey = 'b'.repeat(64);
const declaration = {kind, instructions: 'Synthetic.\n\n', check: {operation: 'scope', capability: 'example.scope'}};
const runner = async (): Promise<never> => {throw new Error('READ_MUST_NOT_INVOKE_PLUGIN');};
const provided = (duplicate = false) => SessionKindProviders.new([
  {pluginId: 'sample-specimens', packageKey: key, submissionKinds: [declaration]},
  ...(duplicate ? [{pluginId: 'other-specimens', packageKey: otherKey, submissionKinds: [declaration]}] : []),
], runner);

async function fixture(t: Parameters<typeof temporary>[0]) {
  const root = temporary(t), sql = await openDatabase(join(root, 'bindings.sqlite'));
  await populateDatabase(sql);
  const store = await AppStore.forTestDatabase(await openManaged(sql, join(root, 'log')), join(root, 'objects'));
  t.after(() => closeDatabase(store.sharedAgentConnection()));
  return store;
}
const context = (store: AppStore) => ({application: {state: (name: string) => {
  assert.equal(name, 'AppStore'); return store;
}}} as unknown as CommandContext);
const dispatch = (store: AppStore, payload: unknown) => dispatchCoreCommand(context(store), 'r1', READ_CONVERSATION_BINDINGS, Buffer.from(JSON.stringify(payload)));
const value = (result: Awaited<ReturnType<typeof dispatch>>) => {
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unreachable');
  return decodeJsonValue(result.result.bytes);
};

async function insert(store: AppStore, id: string, rows: readonly {kind: string; resourceId: string}[]) {
  const guard = await store.connection();
  try {
    await guard.raw.run('insert into agent_conversations(id,title) values(?1,?2)', [id, 'Synthetic']);
    for (const row of rows) await guard.raw.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [id, row.kind, row.resourceId]);
  } finally {await guard.close();}
}

test('reads legacy, empty and multiple persisted bindings with only the current unique provider', async t => {
  const raw = await fixture(t), store = raw.withSessionKinds(provided().providers!);
  const empty = randomUUID(), multi = randomUUID();
  await insert(store, empty, []);
  await insert(store, multi, [{kind, resourceId: 'sample-2'}, {kind, resourceId: 'sample-1'}, {kind: 'note', resourceId: 'note-1'}]);
  const legacy = '00000000-0000-0000-0000-000000000001';
  assert.deepEqual(value(await dispatch(store, {conversationId: legacy})), {bindings: [{kind: 'paper', resourceId: 'paper', provider: null}]});
  assert.deepEqual(value(await dispatch(store, {conversationId: empty})), {bindings: []});
  const missing = await dispatch(store, {conversationId: randomUUID()});
  assert.equal(missing.ok, false);
  if (!missing.ok && missing.error.kind === 'declared') assert.equal(decodeJsonValue(missing.error.bytes), 'notFound');
  else throw new Error('expected notFound');
  assert.deepEqual(value(await dispatch(store, {conversationId: multi})), {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null},
    {kind, resourceId: 'sample-1', provider: {pluginId: 'sample-specimens', packageKey: key}},
    {kind, resourceId: 'sample-2', provider: {pluginId: 'sample-specimens', packageKey: key}},
  ]});
  assert.deepEqual(value(await dispatch(raw.withSessionKinds(undefined), {conversationId: multi})), {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null}, {kind, resourceId: 'sample-1', provider: null}, {kind, resourceId: 'sample-2', provider: null},
  ]});
  // Even a package claiming a Core-owned kind cannot replace its owner.
  const claimsCore = SessionKindProviders.new([{pluginId: 'claimant', packageKey: key,
    submissionKinds: [{...declaration, kind: 'note'}]}], runner);
  const claimed = value(await dispatch(raw.withSessionKinds(claimsCore.providers!), {conversationId: multi}));
  assert.deepEqual(claimed, {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null}, {kind, resourceId: 'sample-1', provider: null}, {kind, resourceId: 'sample-2', provider: null},
  ]});
  const conflict = provided(true);
  assert.deepEqual(conflict.conflicts, [kind]);
  assert.deepEqual(value(await dispatch(raw.withSessionKinds(conflict.providers ?? undefined), {conversationId: multi})), {bindings: [
    {kind: 'note', resourceId: 'note-1', provider: null}, {kind, resourceId: 'sample-1', provider: null}, {kind, resourceId: 'sample-2', provider: null},
  ]});
});

test('rejects malformed input before accessing the store and reports unavailable Core', async () => {
  let accessed = false;
  const unavailable = {application: {state: () => {accessed = true; throw new Error('store unavailable');}}} as unknown as CommandContext;
  for (const input of [{}, {conversationId: 'not-uuid'}, {conversationId: '00000000-0000-0000-0000-000000000000'}, {conversationId: randomUUID(), extra: true}]) {
    const result = await dispatchCoreCommand(unavailable, 'r1', READ_CONVERSATION_BINDINGS, Buffer.from(JSON.stringify(input)));
    assert.equal(result.ok, false);
    if (!result.ok && result.error.kind === 'runtime') assert.equal(result.error.failure.code, 'CORE_COMMAND_ARGUMENTS_INVALID');
    else throw new Error('expected runtime failure');
    assert.equal(accessed, false);
  }
  const result = await dispatchCoreCommand(unavailable, 'r1', READ_CONVERSATION_BINDINGS, Buffer.from(JSON.stringify({conversationId: randomUUID()})));
  assert.equal(result.ok, false);
  if (!result.ok && result.error.kind === 'runtime') assert.equal(result.error.failure.code, 'CORE_COMMAND_UNDECLARED_FAILURE');
  else throw new Error('expected runtime failure');
  assert.equal(accessed, true);
});


test('a failing SQL owner returns an error rather than an empty binding list', async t => {
  const store = await fixture(t), id = randomUUID();
  await insert(store, id, []);
  const guard = await store.connection();
  try {await guard.raw.exec('drop table agent_conversation_bindings');} finally {await guard.close();}
  const result = await dispatch(store, {conversationId: id});
  assert.equal(result.ok, false);
  if (!result.ok && result.error.kind === 'runtime') assert.equal(result.error.failure.code, 'CORE_COMMAND_UNDECLARED_FAILURE');
  else throw new Error('expected runtime failure');
});
