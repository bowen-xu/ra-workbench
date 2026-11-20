import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import type {NoteDocument} from '@research-assistant/workbench-backend-sdk/note-document';
import {withFirstBlockContent} from '../../src/app/literature-catalog-check/note-fixture.mts';
import * as metadata from '../../src/app/literature-catalog-check/metadata-check/fixture.mts';
import * as attachment from '../../src/app/literature-catalog-check/attachment-check/fixture.mts';
import {sources} from '../../src/app/core-sources.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {PRODUCTION_IDENTIFIER} from '../../src/storage/environment.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {artifacts} from '../../src/app/literature-catalog-check/trash-cleanup-check.mts';

test('App fixture edits a frozen SDK document without changing other blocks or block identity', () => {
  const block = Object.freeze({id: 'first', type: 'paragraph', props: Object.freeze({}), content: null, children: Object.freeze([])});
  const rest = Object.freeze({...block, id: 'second'});
  const original: NoteDocument = Object.freeze({schemaVersion: 1n, pageId: 'page', title: 'title', blocks: Object.freeze([block, rest])});
  const content = {kind: 'inline', items: [{type: 'text', text: 'retained body', styles: []}]};
  const edited = withFirstBlockContent(original, content);
  assert.deepEqual(edited, {...original, blocks: [{...block, content}, rest]});
  assert.equal(original.blocks[0]?.content, null);
  assert.equal(edited.blocks[0]?.props, block.props);
  assert.equal(edited.blocks[0]?.children, block.children);
  assert.equal(edited.blocks[1], rest);
  assert.throws(() => withFirstBlockContent({...original, blocks: []}, content), /has no initial block/u);
});

test('original App checker source closures load against installed public SDK entries', async () => {
  for (const entry of [
    'nal-annotation-check', 'attachment-check/fixture', 'context-metadata-fixture/seed',
    'doi-check/fixture', 'import-jobs-check/fixture', 'lifecycle-check/fixture', 'metadata-check/fixture',
    'nal-bootstrap-check/fixture', 'reference-records-check/fixture', 'structured-source-check/fixture',
    'trash-cleanup-check/fixture', 'nal-mutation-check', 'nal-mutation-check/failures',
    'duplicate-merge-check', 'duplicate-review-check', 'reference-records-check/entry', 'trash-cleanup-check',
  ]) await import(`../../src/app/literature-catalog-check/${entry}.mts`);
});

test('cleanup artifact check rejects malformed native manifests before reading resources', async t => {
  await using catalog = new RuntimePluginCatalog(null);
  const resource = t.mock.method(catalog, 'resource', async () => {throw new Error('unexpected resource read');});
  for (const manifest of [null, false, [], {}, {native: null}, {native: []}, {native: {entry: 42}}]) {
    await assert.rejects(artifacts(catalog, {packageKey: 'a'.repeat(64), manifest}), /cleanup package has no native entry/u);
  }
  assert.equal(resource.mock.callCount(), 0);
});

for (const [name, fixture] of [['metadata', metadata], ['attachment', attachment]] as const) {
  test(`original ${name} App fixture saves its Core note and retains it after paired reopen`, async () => {
    const root = fileURLToPath(new URL('../../../../.tmp/app-checker-contracts/', import.meta.url));
    await mkdir(root, {recursive: true});
    const directory = await mkdtemp(path.join(root, `${name}-`));
    await using projection = await openNoteProjectionRuntime();
    let store: AppStore | undefined;
    const open = () => AppStore.open({identifier: PRODUCTION_IDENTIFIER, isDebugBuild: false, usesDevelopmentData: false,
      appDataDirectory: () => path.join(directory, 'data'), appConfigurationDirectory: () => path.join(directory, 'configuration'),
      runtimeEvents: new RuntimeEvents(() => {}),
    }, {...sources(), noteProjectionRuntime: projection});
    try {
      store = await open();
      const saved = await fixture.seed(store);
      assert.deepEqual(await fixture.note(store), saved);
      await store.sharedAgentConnection().close(); store = undefined;
      store = await open();
      assert.deepEqual(await fixture.note(store), saved);
    } finally {
      try {await store?.sharedAgentConnection().close();} finally {await rm(directory, {recursive: true, force: true});}
    }
  });
}
