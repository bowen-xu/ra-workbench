/** Readiness observes actual startup data preparation without checking session scope,
 * starting a backend, or changing either existing conversation-binding command. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import type {CommandContext} from '../../src/app/command-context.mts';
import {READ_CONVERSATION_BINDINGS, READ_CONVERSATION_BINDING_RESOLUTIONS} from '../../src/agent/conversation-bindings.mts';
import {READ_CONVERSATION_SESSION_READINESS} from '../../src/agent/conversation-session-readiness.mts';
import {SessionKindProviders} from '../../src/agent/session-kinds.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {fixture} from './plugin-data-fixture.mts';
import {ID, KIND, bytes, dispatch, encoded, insert, noBackend, open, packageWithKind, runner, value} from './conversation-session-readiness-fixture.mts';

const command = READ_CONVERSATION_SESSION_READINESS;

test('actual migrated data is ready; Core, missing and empty bindings keep their identities and both old command bytes', async t => {
  const f = await fixture(t), sentinel = await packageWithKind(f, {claimsCore: true}), h = await open(f);
  const owner = h.data[0];
  assert.ok(owner !== undefined);
  assert.equal(h.store.pluginSchema(ID)?.kind, 'ready');
  assert.equal(h.store.pluginDataPackageKey(ID), owner.packageKey);
  const provider = {pluginId: owner.pluginId, packageKey: owner.packageKey}, conversationId = randomUUID();
  await insert(h.store, conversationId, [{kind: KIND, resourceId: 'second'}, {kind: KIND, resourceId: 'first'},
    {kind: 'note', resourceId: 'core-note'}, {kind: 'unclaimed', resourceId: 'missing'}]);
  const oldBindings = encoded({bindings: [
    {kind: 'note', resourceId: 'core-note', provider: null},
    {kind: KIND, resourceId: 'first', provider}, {kind: KIND, resourceId: 'second', provider},
    {kind: 'unclaimed', resourceId: 'missing', provider: null},
  ]});
  const oldResolutions = encoded({bindings: [
    {kind: 'note', resourceId: 'core-note', status: 'core', provider: null},
    {kind: KIND, resourceId: 'first', status: 'provider', provider},
    {kind: KIND, resourceId: 'second', status: 'provider', provider},
    {kind: 'unclaimed', resourceId: 'missing', status: 'missing', provider: null},
  ]});
  assert.deepEqual(await bytes(h.store, READ_CONVERSATION_BINDINGS, conversationId), oldBindings);
  assert.deepEqual(await bytes(h.store, READ_CONVERSATION_BINDING_RESOLUTIONS, conversationId), oldResolutions);
  assert.deepEqual(await value(h.store, command, conversationId), {bindings: [
    {kind: 'note', resourceId: 'core-note', resolution: 'core', provider: null, data: null},
    {kind: KIND, resourceId: 'first', resolution: 'provider', provider, data: 'ready'},
    {kind: KIND, resourceId: 'second', resolution: 'provider', provider, data: 'ready'},
    {kind: 'unclaimed', resourceId: 'missing', resolution: 'missing', provider: null, data: null},
  ]});
  assert.deepEqual(await bytes(h.store, READ_CONVERSATION_BINDINGS, conversationId), oldBindings);
  assert.deepEqual(await bytes(h.store, READ_CONVERSATION_BINDING_RESOLUTIONS, conversationId), oldResolutions);
  const empty = randomUUID();
  await insert(h.store, empty, []);
  assert.deepEqual(await value(h.store, command, empty), {bindings: []});
  const absent = await dispatch(h.store, command, {conversationId: randomUUID()});
  assert.equal(absent.ok, false);
  if (!absent.ok && absent.error.kind === 'declared') assert.equal(decodeJsonValue(absent.error.bytes), 'notFound');
  else throw new Error('expected declared notFound');
  await noBackend(sentinel);
});

test('no prepared plugin schema and a real refused migration remain distinct from a declared provider', async t => {
  for (const scenario of ['notPrepared', 'refused'] as const) {
    const f = await fixture(t), sentinel = await packageWithKind(f, scenario === 'refused' ? {migrations: ['this is not SQL']} : {});
    const h = await open(f, {prepareSchema: scenario !== 'notPrepared'}), owner = h.data[0];
    assert.ok(owner !== undefined);
    const schema = h.store.pluginSchema(ID);
    if (scenario === 'notPrepared') assert.equal(schema, undefined);
    else {
      assert.equal(schema?.kind, 'refused');
      if (schema?.kind !== 'refused') throw new Error('actual invalid migration must be refused');
      assert.equal(schema.error.code, 'plugin_data_migration_failed');
    }
    const conversationId = randomUUID();
    await insert(h.store, conversationId, [{kind: KIND, resourceId: 'synthetic'}]);
    assert.deepEqual(await value(h.store, command, conversationId), {bindings: [
      {kind: KIND, resourceId: 'synthetic', resolution: 'provider',
        provider: {pluginId: ID, packageKey: owner.packageKey}, data: scenario},
    ]});
    await noBackend(sentinel);
  }
});

test('a provider naming another key cannot reuse the actual schema prepared for the discovered package', async t => {
  const f = await fixture(t), sentinel = await packageWithKind(f), h = await open(f), owner = h.data[0];
  assert.ok(owner !== undefined);
  assert.equal(h.store.pluginSchema(ID)?.kind, 'ready');
  assert.equal(h.store.pluginDataPackageKey(ID), owner.packageKey);
  const otherKey = owner.packageKey === 'a'.repeat(64) ? 'b'.repeat(64) : 'a'.repeat(64);
  // Only provider identity differs; the schema is still the actual AppStore migration.
  const kinds = SessionKindProviders.new([{...owner, packageKey: otherKey}], runner);
  assert.ok(kinds.providers !== null);
  const store = h.store.withSessionKinds(kinds.providers), conversationId = randomUUID();
  await insert(store, conversationId, [{kind: KIND, resourceId: 'synthetic'}]);
  assert.deepEqual(await value(store, command, conversationId), {bindings: [
    {kind: KIND, resourceId: 'synthetic', resolution: 'provider', provider: {pluginId: ID, packageKey: otherKey}, data: 'identityMismatch'},
  ]});
  await noBackend(sentinel);
});

test('actual competing package declarations keep a conflicted kind without a provider or data claim', async t => {
  const f = await fixture(t), first = await packageWithKind(f);
  const second = await packageWithKind(f, {id: 'sample-twins', migrations: []}), h = await open(f);
  assert.equal(h.selection.complete, true);
  assert.equal(h.selection.listing.packages.length, 2);
  assert.deepEqual(h.store.sessionKindInventory(), {complete: true, conflicts: [KIND]});
  const conversationId = randomUUID();
  await insert(h.store, conversationId, [{kind: KIND, resourceId: 'synthetic'}]);
  assert.deepEqual(await value(h.store, command, conversationId), {bindings: [
    {kind: KIND, resourceId: 'synthetic', resolution: 'conflict', provider: null, data: null},
  ]});
  await noBackend(first); await noBackend(second);
});

test('a real enabled package lost before cold startup leaves discovery incomplete and readiness unknown', async t => {
  const f = await fixture(t), sentinel = await packageWithKind(f), managed = join(f.root, 'managed');
  let packageKey: string;
  {
    await using catalog = new RuntimePluginCatalog(null);
    await catalog.attachManagedRoot(managed);
    packageKey = (await catalog.installManagedPlugin(join(f.packages, ID), (await catalog.managedPlugins()).revision)).packageKey;
    await catalog.setManagedPlugin(ID, true, false, (await catalog.managedPlugins()).revision);
  }
  await rm(join(managed, 'packages', packageKey, 'backend', 'main.mjs'));
  const catalog = new RuntimePluginCatalog(null);
  await catalog.attachManagedRoot(managed);
  const h = await open(f, {catalog});
  assert.equal(h.selection.complete, false);
  assert.deepEqual(h.store.sessionKindInventory(), {complete: false, conflicts: []});
  const conversationId = randomUUID();
  await insert(h.store, conversationId, [{kind: KIND, resourceId: 'synthetic'}, {kind: 'note', resourceId: 'core-note'}]);
  assert.deepEqual(await value(h.store, command, conversationId), {bindings: [
    {kind: 'note', resourceId: 'core-note', resolution: 'core', provider: null, data: null},
    {kind: KIND, resourceId: 'synthetic', resolution: 'unknown', provider: null, data: null},
  ]});
  await noBackend(sentinel);
});

test('malformed readiness requests are rejected before access to Core and unavailable Core remains an error', async () => {
  let accesses = 0;
  const unavailable = {application: {state() {accesses++; throw new Error('Core unavailable');}}} as unknown as CommandContext;
  for (const input of [null, [], {}, {conversationId: 'not-uuid'}, {conversationId: '00000000-0000-0000-0000-000000000000'},
    {conversationId: randomUUID(), extra: true}]) {
    const reply = await dispatchCoreCommand(unavailable, 'malformed', command, Buffer.from(JSON.stringify(input)));
    assert.equal(reply.ok, false);
    if (!reply.ok && reply.error.kind === 'runtime') assert.equal(reply.error.failure.code, 'CORE_COMMAND_ARGUMENTS_INVALID');
    else throw new Error('expected invalid arguments');
    assert.equal(accesses, 0);
  }
  const reply = await dispatchCoreCommand(unavailable, 'unavailable', command, Buffer.from(JSON.stringify({conversationId: randomUUID()})));
  assert.equal(reply.ok, false);
  if (!reply.ok && reply.error.kind === 'runtime') assert.equal(reply.error.failure.code, 'CORE_COMMAND_UNDECLARED_FAILURE');
  else throw new Error('expected unavailable Core failure');
  assert.equal(accesses, 1);
});
