import {closeFixtureDatabase} from '../../database-fixture-owner.mts';
import {requiredValue as requireFixtureValue} from "../../serde-value.mts";
/** All original duplicate_review/tests/fixture.rs bodies. Only finite wire replies are canned. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {F64BitsV1, type DuplicateDecisionRequestV1} from '@research-assistant/workbench-backend-sdk/duplicate-review';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {LiteratureTraceService} from '../../../../src/runtime-plugins/literature-trace/service.mts';
import {stageFor} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {Fixture as CoreFixture, PAGE} from '../general-knowledge-original/duplicate-fixture.mts';
import {literatureFixture, TempDir, readManifest, array, exists} from '../native/package-original-fixture.mts';
import {resourceDirectory} from './data-original-fixture.mts';
import {tasks, locked, rows, timeout} from './service-reference-original-fixture.mts';
import {HOST, EARLY_SHUTDOWN, SQL} from './service-duplicate-review-original-resources.mts';
export {tasks, locked, rows, timeout, SQL, PAGE};
export type Mode = 'history' | 'rejected' | 'tamperedCandidates' | 'changedReady' | 'applied' | 'wrongFinish';
export function request(): DuplicateDecisionRequestV1 {return {candidateId: 'candidate', decision: 'dismiss'};}
export class Fixture {
  private constructor(readonly data: CoreFixture, readonly service: LiteratureTraceService, readonly key: string, readonly package_: TempDir, readonly observations: TempDir, private readonly calls: string, private readonly inputDirectory: string, private readonly executionDirectory: string) {}
  static async new(t: TestContext, mode: Mode) {
    const data = await CoreFixture.new(t); await data.candidate('candidate', 0.72); await data.read(db => db.exec(SQL.fixture[0]));
    let first: CatalogOutput;
    if (mode === 'history') first = {kind: 'mergeOperations', items: []};
    else if (mode === 'rejected') first = {kind: 'duplicateDecisionPreparation', outcome: {kind: 'rejected', error: {code: 'invalid_input', message: '不支持的文献类型：DISMISS'}}};
    else if (mode === 'tamperedCandidates') first = {kind: 'duplicateCandidates', items: [{id: 'candidate', leftItemId: 'survivor', leftTitle: 'tampered title', rightItemId: 'source', rightTitle: 'Synthetic source', reason: 'doi', confidenceBits: F64BitsV1.fromF64(0.72)}]};
    else {let prepared = request(); if (mode === 'changedReady') prepared = {...prepared, candidateId: 'swapped-candidate'}; first = {kind: 'duplicateDecisionPreparation', outcome: {kind: 'ready', request: prepared}};}
    const finish: CatalogOutput = mode === 'wrongFinish' ? {kind: 'mergeOperations', items: []} : {kind: 'duplicateDecisionCompletion', outcome: {kind: 'applied'}}, observations = await TempDir.create(t), calls = path.join(observations.path, 'calls'); assert.equal(calls.includes("'"), false);
    let script = HOST.replaceAll('__CALL_LOG__', calls).replaceAll('__EARLY_SHUTDOWN__', mode === 'history' ? EARLY_SHUTDOWN : '').replaceAll('__FIRST_OP__', mode === 'history' ? 'projectMergeOperations' : mode === 'tamperedCandidates' ? 'projectDuplicateCandidates' : 'prepareDuplicateDecision').replaceAll('__FIRST_LOG__', mode === 'history' ? 'history' : mode === 'tamperedCandidates' ? 'candidates' : 'prepare').replaceAll('__STOP_FIRST__', mode === 'changedReady' || mode === 'tamperedCandidates' ? 'yes' : 'no').replaceAll('__STOP_FINISH__', mode === 'wrongFinish' ? 'yes' : 'no');
    for (const [marker, output] of [['__FIRST_REPLY__', first], ['__FINISH_REPLY__', finish]] as const) {const encoded = Buffer.from(CatalogOutputSerde.encode(output)).toString(); assert.equal(encoded.includes("'"), false, 'fixed synthetic shell literal'); script = script.replaceAll(marker, encoded);}
    const {root: package_, catalog} = await literatureFixture(t, Buffer.from(script)), root = path.join(package_.path, 'writing'), file = path.join(root, 'manifest.json'), manifest = await readManifest(file); array(manifest.provides).push({id: 'literature.duplicate-review', version: 1n}); await fs.writeFile(file, encodeJsonValue(manifest));
    for (const name of ['duplicate-candidates-list.v1.sql', 'duplicate-candidate-decide.v1.sql', 'duplicate-merge-history.v1.sql']) await fs.copyFile(path.join(resourceDirectory(), name), path.join(root, 'data', name));
    const key = requireFixtureValue((await catalog.discover()).packages[0]).packageKey, staged = await stageFor(catalog, key, NativeProfile.NoteTraceDecision); assert.ok(staged.inputDirectory); const inputDirectory = staged.inputDirectory.path(), executionDirectory = staged.directory.path(), host = NativeHost.spawnFor(staged, key, NativeProfile.NoteTraceDecision); await timeout(host.initialize());
    const service = new LiteratureTraceService(catalog), slot = await service.hostMutex.acquire(); try {service.host = host;} finally {slot.release();} return new Fixture(data, service, key, package_, observations, calls, inputDirectory, executionDirectory);
  }
  async steps(): Promise<string[]> {return (await fs.readFile(this.calls, 'utf8')).split(/\r?\n/).filter((line, i, lines) => i !== lines.length - 1 || line !== '');}
  observation() {return observation(this.data);}
  async assertCleaned(): Promise<void> {const slot = await this.service.hostMutex.acquire(); try {assert.equal(this.service.host, null);} finally {slot.release();} assert.equal(this.service.cleanupFailed.value, false); assert.equal(await exists(this.inputDirectory), false); assert.equal(await exists(this.executionDirectory), false);}
  async cold() {tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.data.db); await this.service.shutdown(); return this.data.reopen();}
  async releaseFenced(): Promise<void> {tasks.assertOperationsReleased(this.service); tasks.assertOperationsReleased(this.data.db); await assert.rejects(this.data.db.lock()); await this.service.shutdown(); await closeFixtureDatabase(this.data.db);}
}
export function observation(data: CoreFixture): Promise<readonly [string | null, boolean, bigint]> {return data.read(async db => {const row = (await rows(db, SQL.fixture[1]))[0]!; assert.ok(row[0] === null || typeof row[0] === 'string'); assert.equal(typeof row[2], 'bigint'); assert.ok(typeof row[2]==='bigint'); return [row[0], row[1] !== 0n, row[2]] as const;});}
