import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {encodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PreparedDuplicateUndoV1Serde} from '@research-assistant/workbench-backend-sdk/duplicate-undo';
import {preparedUndo, recordedCases, contractReply} from '../original/runtime-plugins/general-duplicates-original/undo-policy-fixture.mts';

test('all frozen duplicate undo preparations use public decoding and the exact snapshot byte identity', () => {
  let cases = 0;
  for (const entry of recordedCases()) {
    assert.ok(isJsonObject(entry));
    if (entry.kind !== 'undo') continue;
    assert.ok(entry.input !== undefined && entry.output !== undefined);
    const raw = Buffer.from(encodeJsonValue(entry.input)).toString();
    assert.deepEqual(contractReply('undo', entry.input), entry.output);
    const result = preparedUndo(raw);
    assert.equal(result.snapshotSha256, createHash('sha256').update(raw).digest('hex'));
    assert.deepEqual(PreparedDuplicateUndoV1Serde.decode(PreparedDuplicateUndoV1Serde.encode(result)), result);
    const spaced = preparedUndo(` ${raw} `);
    assert.notEqual(spaced.snapshotSha256, result.snapshotSha256);
    assert.deepEqual({...spaced, snapshotSha256: result.snapshotSha256}, result);
    cases++;
  }
  assert.equal(cases, 15);
});
