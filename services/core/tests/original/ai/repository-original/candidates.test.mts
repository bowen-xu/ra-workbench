import {sqlInteger} from '../../sqlite-values.mts';
/** Original candidate persistence1/query2 bodies, including exact corruption fixtures. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getCandidate} from '../../../../src/ai/candidate-repository.mts';
import {database, insertSelectionSource, seed, save, selectionPayload, scalar, json} from './fixture.mts';
test('committed_candidate_does_not_depend_on_optional_view_assembly', async () => {
  const db = await database(); try {
    const [anchor] = await insertSelectionSource(db), [run, bundle] = await seed(db, anchor), content = json(selectionPayload('候选提交不能依赖可选摘要读取。'));
    await db.exec('drop table ai_candidate_summary_versions;'); const committed = await save(db, run.id, bundle, content);
    await assert.rejects(getCandidate(db, committed.id));
    const repeated = await save(db, run.id, bundle, content); assert.equal(repeated.id, committed.id); assert.equal(repeated.payloadHash(), committed.payloadHash());
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from ai_candidates where run_id = ?1', [run.id])), 1n);
    assert.equal(sqlInteger(await scalar(db, 'select count(*) from ai_candidate_revisions where candidate_id = ?1', [committed.id])), 1n);
  } finally {await db.close();}
});
