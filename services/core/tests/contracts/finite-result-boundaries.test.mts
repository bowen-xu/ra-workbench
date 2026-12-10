import assert from 'node:assert/strict';
import {test} from 'node:test';
import {RequestSerde, type Request} from '../../src/agent/workspace-application-commands.mts';

test('writing application schema retains its original field dictionary and empty checkpoint defaults', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const request: Request = {action: 'prepareRollback', scope: {conversationId: id, manuscriptId: id, proposalId: id, operationId: id}, buffers: [], checkpointVersions: []};
  assert.deepEqual(RequestSerde.decode(RequestSerde.encode(request)), request);
  const {checkpointVersions: _checkpoints, ...withoutCheckpoints} = request;
  assert.deepEqual(RequestSerde.decode(Buffer.from(JSON.stringify(withoutCheckpoints))), request);
});
