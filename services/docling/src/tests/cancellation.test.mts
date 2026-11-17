import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pipeline } from '../engine/pipeline.mts';

test('cancellation checked before PDF decode can be cleared for reuse', async () => {
  const pipeline = await Pipeline.new(); const control = new AbortController(); control.abort(); pipeline.setCancelFlag(control.signal);
  await assert.rejects(pipeline.convertOutcome(Buffer.from('not a PDF'), null, 'fixture'), /cancelled/);
  pipeline.setCancelFlag(null);
  await assert.rejects(pipeline.convertOutcome(Buffer.from('not a PDF'), null, 'fixture'), cause => cause instanceof Error && !cause.message.includes('cancelled'));
});
