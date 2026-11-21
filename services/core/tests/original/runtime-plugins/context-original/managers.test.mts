/** Original retrieval manager2 and research export manager/writer2 cases. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {ConceptRetrievalManager} from '../../../../src/runtime-plugins/literature-retrieval/manager.mts';
import {ResearchExportManager} from '../../../../src/runtime-plugins/literature-export/manager.mts';
import {ResearchExportError} from '../../../../src/runtime-plugins/literature-export/index.mts';
import {writeExport} from '../../../../src/runtime-plugins/literature-export/writer.mts';
import {TempDir} from '../general-original/fixture.mts';
function register(manager: ConceptRetrievalManager, id: string): CancellationSignal {
  const method: unknown = Reflect.get(manager, 'register'); assert.ok(typeof method === 'function');
  const signal: unknown = Reflect.apply(method, manager, [id]); assert.ok(signal instanceof CancellationSignal); return signal;
}
test('cancellation_is_scoped_to_the_registered_preview', async () => {
  const manager = new ConceptRetrievalManager(), first = register(manager, 'preview-1'), second = register(manager, 'preview-2'); assert.equal(await manager.cancel('preview-1'), true); assert.equal(first.isCancelled(), true); assert.equal(second.isCancelled(), false); manager.release('preview-1'); assert.equal(await manager.cancel('missing'), false);
});
test('owned_registration_releases_on_return_and_unwind_without_releasing_other_slots', async () => {
  const manager = new ConceptRetrievalManager(); using other = manager.registerOwned('other'); const registration = manager.registerOwned('request'); assert.throws(() => manager.registerOwned('request')); registration[Symbol.dispose](); assert.equal(await manager.cancel('request'), false);
  assert.throws(() => {using registration = manager.registerOwned('request'); throw new Error('synthetic preview panic');}); assert.equal(await manager.cancel('request'), false); assert.equal(await manager.cancel('other'), true); assert.equal(other.signal().isCancelled(), true);
});
test('owns_one_cancellable_export', () => {
  const manager = new ResearchExportManager(); manager.begin(); assert.throws(() => manager.begin(), error => error instanceof ResearchExportError && error.kind === 'Busy'); assert.equal(manager.cancel(), true);
  assert.throws(() => manager.checkCancelled(), error => error instanceof ResearchExportError && error.kind === 'Cancelled'); manager.finish(); assert.equal(manager.cancel(), false);
});
test('publication_failure_after_both_writes_removes_the_original_temporary_directory', async () => {
  await using directory = await TempDir.new(); const bundle = {exportedAt:'missing/target',manifestJson:'{}',markdown:'Synthetic export',objectCount:0n,sourceCount:0n};
  await assert.rejects(writeExport(directory.path, bundle, new ResearchExportManager()), error => error instanceof ResearchExportError && error.kind === 'Io'); assert.equal((await readdir(directory.path)).length, 0);
});
