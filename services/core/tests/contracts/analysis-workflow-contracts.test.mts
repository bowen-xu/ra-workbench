import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {AiCommandError} from '../../src/ai/error.mts';
import {StorageError} from '../../src/storage/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../src/runtime-plugins/native/profile.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {recoverStartupCandidates} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/recovery.mts';

test('analysis command boundary rejects non-JSON details without exposing the original object', () => {
  for (const value of [undefined, new Error('PRIVATE_INPUT'), {code: 'synthetic', message: 'PRIVATE_INPUT', invalid: () => undefined}]) {
    const error = AiCommandError.fromAnalysisWorkflow(value);
    assert.equal(error.code(), 'plugin_host_response_mismatch'); assert.ok(!JSON.stringify(error.toJSON()).includes('PRIVATE_INPUT'));
  }
  const exact = AiCommandError.fromAnalysisWorkflow({code: 'synthetic', message: 'synthetic', revision: 18446744073709551615n});
  assert.equal(exact.toJSON().revision, 18446744073709551615n);
});

test('analysis startup failure preserves the selected native cause at the storage boundary', async t => {
  const db = await sqlite3.open(':memory:'); t.after(async () => {await db.close();});
  const owner = new LiteratureTraceService(new RuntimePluginCatalog(null)), native = NativeHostError.forProfile(NativeProfile.SourceTrace, 'synthetic_stopped', 'synthetic stopped');
  native.requestId = 'request'; t.mock.method(owner, 'available', () => {throw native;});
  await assert.rejects(recoverStartupCandidates(owner, db, 'a'.repeat(64)), error => error instanceof StorageError && error.code === 'STORAGE_NATIVE_STARTUP' && error.cause === native && error.message.includes('synthetic_stopped'));
});
