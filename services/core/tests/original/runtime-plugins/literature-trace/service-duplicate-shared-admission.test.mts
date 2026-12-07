/** The history SQL is also an admission prerequisite for the other two legacy
 * operations. The synthetic Native host is used only to detect dispatch; the
 * service, accepted package resources and database owner are real. */
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {failure} from '../native/package-original-fixture.mts';
import {Fixture} from './service-duplicate-review-original-fixture.mts';

for (const kind of ['Candidates', 'Decide'] as const) for (const snapshot of ['existing', 'rediscovered'] as const) {
  test(`${kind} rejects a changed history resource using the ${snapshot} snapshot before dispatch`, async t => {
    // This mode's host accepts shutdown without receiving a domain operation.
    const f = await Fixture.new(t, 'history');
    try {
      const observe = () => f.data.read(async db => ({
        candidate: await db.get("select decision, decided_at from duplicate_candidates where id='candidate'"),
        operations: await db.get('select count(*) as count from synthetic_service_decision_observations'),
      }));
      const before = await observe();
      const target = path.join(f.package_.path, 'writing/data/duplicate-merge-history.v1.sql');
      await writeFile(target, Buffer.concat([await readFile(target), Buffer.from('\n')]));
      const key = snapshot === 'existing' ? f.key : (await f.service.catalog.discover()).packages[0]!.packageKey;
      const request = kind === 'Candidates' ? {kind: 'Candidates' as const}
        : {kind: 'Decide' as const, request: {candidateId: 'candidate', decision: 'dismiss'}};
      const error = await failure(() => f.service.reviewDuplicates(f.data.db, key, request));
      assert.equal(error.code, snapshot === 'existing' ? 'runtime_plugin_resource_changed' : 'runtime_plugin_data_digest_mismatch');
      assert.equal(error.packageKey, key);
      assert.deepEqual(await f.steps(), ['initialize'], 'the Native host received no domain operation');
      assert.deepEqual(await observe(), before);
    } finally {await f.service.shutdown();}
  });
}
