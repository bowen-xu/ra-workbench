import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import {AiError} from '../../src/ai/error.mts';
import {JournalError} from '../../src/agent/repository/journal.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {isPreparationFailure, preparePortraitSources} from '../../src/runtime-plugins/literature-trace/service/paper-prepare.mts';
import {Error as PreparationError} from '../../src/runtime-plugins/literature-trace/service/paper-prepare/failure.mts';
import {semantic} from '../../src/runtime-plugins/literature-concepts/execute.mts';
import {ConceptResources} from '../../src/runtime-plugins/literature-concepts/resources.mts';
import {ConceptFailure} from '../../src/runtime-plugins/literature-concepts/failure.mts';
import {optional} from '../../src/runtime-plugins/literature-concepts/data.mts';
import {readSelected} from '../../src/runtime-plugins/literature-retrieval/commands.mts';
import {fixture as appFixture} from './attachment-pdf-execution-fixture.mts';
import {fixture as knowledgeFixture} from './nal-merge-import-fixture.mts';

test('preparation failure recognition keeps exact image progress and rejects malformed or foreign tuples', () => {
  const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'synthetic_failure', 'synthetic refusal');
  native.instanceId = 'instance'; native.requestId = 'request';
  const error = new PreparationError({kind: 'Native', error: native});
  const progress = {imageWriteStarted: true, savedImageAssetCount: 9007199254740993n};
  assert.ok(isPreparationFailure([error, null])); assert.ok(isPreparationFailure([error, progress]));
  for (const value of [[], [error], [error, undefined], [error, {}], [error, {...progress, savedImageAssetCount: 1}], [new Error('foreign'), null]]) assert.equal(isPreparationFailure(value), false);
  const wire = error.intoWire(false, 'package', progress);
  assert.equal(wire.code, 'synthetic_failure'); assert.equal(wire.packageKey, 'package');
  assert.equal(wire.imageObjectWriteStarted, true); assert.equal(wire.savedImageAssetCount, progress.savedImageAssetCount);
  const ai = error.intoAi('package', progress); assert.equal(ai.nativeWorkflowFailure(), native);
});

test('preparation entry preserves original native failures and reports unexpected arrays through the worker boundary', async t => {
  const f = await appFixture(t), owner = new LiteratureTraceService(new RuntimePluginCatalog(path.join(f.directory, 'catalog')));
  const native = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'synthetic_failure', 'synthetic refusal');
  for (const cause of [native, [new Error('PRIVATE_WORKER'), null]]) {
    const mocked = t.mock.method(owner, 'available', () => {throw cause;});
    try {await assert.rejects(preparePortraitSources(owner, f.store, 'package', 'paper', []), error => {
      assert.ok(error instanceof AiError); const failure = error.nativeWorkflowFailure();
      assert.equal(failure.code, cause === native ? 'synthetic_failure' : 'plugin_host_paper_preparation_unsettled');
      assert.equal(failure.packageKey, 'package'); assert.ok(!String(error).includes('PRIVATE_WORKER')); return true;
    });} finally {mocked.mock.restore();}
  }
});

test('concept semantic registration preserves actual resource failure phase and propagates foreign exceptions', async t => {
  const f = await knowledgeFixture(t), resources = await ConceptResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  const id = await f.io.createConcept('Synthetic', 'explanation'), concept = await f.merge.bootstrap.readConceptIn(f.db, id);
  await semantic(f.db, resources, concept);
  await f.db.exec('drop table semantic_representations');
  await assert.rejects(semantic(f.db, resources, concept), error => {
    assert.ok(error instanceof ConceptFailure); assert.equal(error.phase, 'semantic');
    assert.equal(error.problem.kind, 'data'); assert.notEqual(error.semanticPhase, null); return true;
  });
  const foreign = Symbol('foreign'); const mocked = t.mock.method(resources, 'resource', () => {throw foreign;});
  try {await assert.rejects(semantic(f.db, resources, concept), error => error === foreign);} finally {mocked.mock.restore();}
});

test('journal failures retain private original causes while public codes and retrieval validation stay stable', async t => {
  const cause = new Error('PRIVATE_SQL'), error = new JournalError('Corrupt', cause);
  assert.equal(error.code, 'Corrupt'); assert.equal(error.cause, cause);
  assert.ok(!JSON.stringify(error).includes('PRIVATE_SQL')); assert.equal(error.message, 'journal content is corrupt or unsupported');
  const f = await appFixture(t);
  await assert.rejects(readSelected(f.store, ' '), failure => {
    assert.ok(failure !== null && typeof failure === 'object' && 'code' in failure && 'message' in failure);
    assert.equal(failure.code, 'invalid_input'); assert.equal(failure.message, '概念网络检索 trace ID 无效'); return true;
  });
  assert.deepEqual(optional(null), {kind: 'null', value: null});
});
