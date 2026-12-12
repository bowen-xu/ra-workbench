import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {agentImportLegacyContextConfigurations} from '../../src/agent/context-session/configuration.mts';

test('agentImportLegacyContextConfigurations skips deleted/missing conversations without throwing ConversationUnavailable', async t => {
  const parent = resolve('.tmp/legacy-context-import-test');
  await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'case-'));
  const runtime = await openNoteProjectionRuntime();
  let store: AppStore | undefined;
  t.after(async () => {
    try {
      await store?.sharedAgentConnection().close();
    } finally {
      runtime.close();
      await rm(root, {recursive: true, force: true});
    }
  });

  const paths = {
    dataDirectory: join(root, 'data'),
    agentConfigurationDirectory: join(root, 'configuration'),
  };
  const ports = AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime});
  store = await AppStore.openWithPaths(paths, ports);

  const result = await agentImportLegacyContextConfigurations(store, [
    {
      conversationId: 'b768fc81-9de2-42ed-9e6f-2c6512fc4aa0',
      state: {schemaVersion: 1n, persistent: [], temporary: []},
    },
  ]);
  assert.equal(result.importedContextCount, 0n);
  assert.deepEqual(result.deferredContextIds, []);
});
