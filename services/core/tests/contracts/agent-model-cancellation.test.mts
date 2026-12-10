import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {managedFixture, db} from '../original/agent/workspace-submission-original/preparation-original-fixture.mts';
import {createPreparationConcurrency} from '../original/agent/workspace-submission-original/prepare-model-retention-original-node.mts';
import {Gate} from '../original/runtime-plugins/project-role/retained-file-original-fixture.mts';

const runtime = createPreparationConcurrency();
const within = <T,>(pending: Promise<T>) => runtime.timeout(5000, pending);

test('canceling a real model-settings observation retains its SQL lease and stops the awaiting continuation', async t => {
  const f = await managedFixture(t, true), gate = new Gate();
  const [entered, started] = runtime.channel<void>(), [closed, closing] = runtime.channel<void>();
  let closes = 0, continued = false, paused = false;
  await db(f, async connection => {
    runtime.scalarFunction(connection, 'original_model_settings_pause', 1, 'utf8', async args => {
      if (!paused) {paused = true; entered.send(undefined); await gate.wait();}
      return args.integer(0);
    });
    // Same observable view boundary as the original prepare_model_retention cases.
    await connection.exec('alter table llm_provider_configs rename to synthetic_model_providers;create view llm_provider_configs as select provider_id,original_model_settings_pause(enabled) as enabled,base_url,timeout_ms,updated_at from synthetic_model_providers');
  });
  const controller = new AbortController(), reason = new Error('synthetic model observer canceled');
  await using owner = new WorkerRetention({async [Symbol.asyncDispose]() {closes++; closed.send(undefined);}});
  const preparing = (async () => {
    const model = await f.models.prepareRetained('Writing', null, owner, controller.signal);
    continued = true; return model;
  })();
  try {
    await within(started.recv()); controller.abort(reason);
    await assert.rejects(within(preparing), cause => cause === reason);
    await owner[Symbol.asyncDispose](); assert.equal(closes, 0); assert.equal(continued, false);
  } finally {gate.releaseAll();}
  await within(closing.recv()); assert.equal(closes, 1); assert.equal(continued, false);
  // The same real SQL owner remains usable; no model or provider is called.
  assert.equal((await f.models.prepare('Writing', null)).identity().providerId, 'deepseek');
});

test('a canceled model preparation never starts its preview factory', async t => {
  const f = await managedFixture(t, true), controller = new AbortController();
  const reason = new Error('synthetic preparation canceled before start');
  let started = 0;
  f.models.preview = () => {started++; throw new Error('factory must not start');};
  controller.abort(reason);
  await assert.rejects(f.models.prepare('Writing', null, controller.signal), cause => cause === reason);
  assert.equal(started, 0);
});

test('canceling an asynchronous preview preparation retains its late failure without resuming the consumer', async t => {
  const f = await managedFixture(t, true), gate = new Gate(), controller = new AbortController();
  const [entered, started] = runtime.channel<void>(), [closed, closing] = runtime.channel<void>();
  const reason = new Error('synthetic preview observer canceled');
  f.models.preview = async () => {
    entered.send(undefined);
    try {await gate.wait(); throw new Error('synthetic late factory failure');}
    finally {closed.send(undefined);}
  };
  const pending = f.models.prepare('Writing', null, controller.signal);
  try {
    await within(started.recv()); controller.abort(reason);
    await assert.rejects(pending, cause => cause === reason);
  } finally {gate.releaseAll();}
  await within(closing.recv()); await setImmediate();
});
