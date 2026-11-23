import assert from 'node:assert/strict';
import {test} from 'node:test';
import {OriginalArcNode} from './original-arc-node.mts';
import {setupWithConnection} from './fixture.mts';

test('explicit Arc owner closes the real SQL/log pair before weak upgrade becomes empty', async () => {
  const [[service], database] = await setupWithConnection();
  const binding = new OriginalArcNode();
  const weak = binding.weakDatabaseOwner(database);
  assert.equal(weak.upgrade(), database);
  await binding.releaseOriginalReferences([service, database]);
  assert.equal(weak.upgrade(), null);
  assert.equal(database.owner === undefined ? true : (await database.owner.inspect()).closed, true);
  const guard = await database.raw.acquire();
  try { assert.equal(guard.value.open, false); } finally { guard.release(); }
  await binding.releaseOriginalReferences([]);
});
