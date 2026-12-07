import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {directoryFixture, deferred} from './workspace-directory-fixture.mts';
import type {PluginReadScope} from '../../src/plugin-data/read-scope.mts';
import {ContextSourceProviders} from '../../src/agent/context-session/source-providers.mts';
import {listDirectories, setDirectory} from '../../src/agent/context-session/workspace.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/catalog.mts';
import {CatalogCommandError} from '../../src/agent/catalog-commands.mts';

test('actual directory provider keeps both questions, latest title/null, and Core reservation until settlement', async t => {
  for (const mode of ['rename', 'missing']) {
    const f = await directoryFixture(t, mode), entered = deferred(), release = deferred();
    f.pause(async () => {if (f.observations.length === 2) {entered.resolve(); await release.promise;}});
    const pending = f.set(null, f.target);
    await entered.promise;
    assert.throws(() => f.sessions.tasks().reserveIdle(f.conversation));
    let otherFinished = false;
    const other = f.bindings().then(value => {otherFinished = true; return value;});
    await setImmediate();
    assert.equal(otherFinished, false);
    release.resolve();
    const value = await pending;
    assert.equal(value?.title ?? null, mode === 'rename' ? 'Final title' : null);
    assert.deepEqual(await other, [f.target]);
    assert.deepEqual(f.observations, [{bindings: [], fence: true}, {bindings: [f.target], fence: true}]);
    using idle = f.sessions.tasks().reserveIdle(f.conversation);
  }
});

test('actual directory second failures retain declared details or host code and roll back', async t => {
  for (const mode of ['fail', 'participant-fail', 'crash', 'protocol']) {
    const f = await directoryFixture(t, mode);
    await assert.rejects(f.set(null, f.target), cause => {
      assert.ok(cause instanceof PluginDataError);
      assert.equal(cause.code, mode === 'fail' ? 'synthetic_directory_refused' : mode === 'participant-fail' ? 'synthetic_participant_refused' : mode === 'protocol' ? 'plugin_backend_protocol_invalid' : 'plugin_backend_exited');
      if (mode === 'fail' || mode === 'participant-fail') {
        assert.ok(cause instanceof PluginDeclaredError);
        assert.equal(cause.details.marker, mode === 'fail' ? 'second' : 'retained');
        assert.equal(cause.outcome, 'rolledBack');
      }
      return true;
    });
    assert.deepEqual(await f.bindings(), []);
    using idle = f.sessions.tasks().reserveIdle(f.conversation);
  }
});

test('clearing a selected directory does not enter the stopped provider', async t => {
  const f = await directoryFixture(t);
  await f.set(null, f.target);
  await f.service.shutdown();
  assert.equal(await f.set(f.target, null), null);
  assert.deepEqual(await f.bindings(), []);
  assert.equal(f.observations.length, 2);
});

test('a read scope queued behind its provider is cancelled before borrowing SQL', async t => {
  const f = await directoryFixture(t), held = deferred(), release = deferred(), cancelled = new AbortController();
  const first = f.service.withReadScope({packageKey: f.key, capability: 'sample.directories', operation: 'list_directories'}, async scope => {
    held.resolve(); await release.promise;
    return scope.read({request: {question: 'title', id: f.target}});
  });
  await held.promise;
  const waiting = f.service.withReadScope({packageKey: f.key, capability: 'sample.directories', operation: 'list_directories', signal: cancelled.signal}, async () => assert.fail('cancelled scope must never acquire SQL'));
  cancelled.abort();
  await assert.rejects(waiting, cause => cause instanceof PluginDataError && cause.code === 'plugin_backend_cancelled' && cause.outcome === 'notStarted');
  release.resolve();
  await first;
  assert.equal(f.observations.length, 1);
});

test('a policy restoration failure fences the actual SQL owner before further Core work', async t => {
  const f = await directoryFixture(t, 'policy-fail');
  const recovery = (cause: unknown) => cause instanceof DataError && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_recovery_required';
  const database = f.store.sharedAgentConnection(), close = database.close.bind(database);
  // Final close physically releases SQL/log but reports the retained recovery
  // requirement. Observe that exact error, then let the fixture close its host/runtime.
  t.mock.method(database, 'close', async () => {await assert.rejects(close(), recovery);});
  await assert.rejects(f.set(null, f.target));
  await assert.rejects(f.bindings(), recovery);
});

test('unconfirmed commit or rollback fences the actual owner instead of admitting later SQL', async t => {
  for (const mode of ['commit-unknown', 'rollback-fail']) {
    const f = await directoryFixture(t, mode);
    const recovery = (cause: unknown) => cause instanceof DataError && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_recovery_required';
    const database = f.store.sharedAgentConnection(), close = database.close.bind(database);
    t.mock.method(database, 'close', async () => {await assert.rejects(close(), recovery);});
    await assert.rejects(f.set(null, f.target));
    await assert.rejects(f.bindings(), recovery);
  }
});

test('read scopes pin the selected package and reject parallel or expired exchanges', async t => {
  const f = await directoryFixture(t, 'rival');
  assert.equal((await f.set(null, f.target))?.title, 'Initial title');
  let saved: PluginReadScope | undefined;
  await f.service.withReadScope({packageKey: f.key, capability: 'sample.directories', operation: 'list_directories'}, async scope => {
    saved = scope;
    const read = scope.read({request: {question: 'title', id: f.target}});
    await assert.rejects(scope.read({}), cause => cause instanceof PluginDataError && cause.code === 'plugin_read_scope_invalid');
    await read;
  });
  assert.ok(saved);
  await assert.rejects(saved.read({}), cause => cause instanceof PluginDataError && cause.code === 'plugin_read_scope_invalid');
});

test('ordinary injected providers keep reads; directory changes require the explicit scoped port', async t => {
  const f = await directoryFixture(t);
  let asked = 0;
  const {providers} = ContextSourceProviders.new([{pluginId: 'sample-injection', packageKey: 'a'.repeat(64),
    contextSources: [{kind: 'manuscript', directory: 'list_directories', directoryCapability: 'sample.directories'}]}], async () => {
    asked++; return {manuscripts: [{id: f.target, title: 'Injected title'}]};
  });
  assert.ok(providers);
  assert.equal(providers.withQuestionScope, undefined);
  const store = f.store.withContextSourceProviders(providers), catalog = SqliteConversationCatalog.fromAppStore(store);
  assert.equal((await listDirectories(store))[0]?.title, 'Injected title');
  await assert.rejects(setDirectory(store, catalog, f.sessions, {conversationId: f.conversation, expectedDirectoryId: null, directoryId: f.target}),
    cause => cause instanceof CatalogCommandError && cause.kind === 'Unavailable');
  assert.equal(await setDirectory(store, catalog, f.sessions, {conversationId: f.conversation, expectedDirectoryId: null, directoryId: null}), null);
  assert.equal(asked, 1);
});
