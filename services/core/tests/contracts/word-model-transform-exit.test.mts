import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {AiCommandError} from '../../src/ai/error.mts';
import {WordExplanationManager, explainDictionaryWord} from '../../src/ai/word-explanation.mts';
import {PluginBackend} from '../../src/plugin-data/backend.mts';
import {actual, actualPackage, explanation, model, response, word} from './word-model-transforms-fixture.mts';

for (const phase of ['prepare', 'parse'] as const) {
  test(`real selected backend exiting before ${phase} dispatch does not repeat the model call`,
    {skip: actualPackage === undefined, timeout: 60_000}, async t => {
      const f = await actual(t), manager = new WordExplanationManager(f.store.modelTransforms());
      const originalSend = PluginBackend.prototype.send;
      const operation = phase === 'prepare' ? 'prepare_word_explanation' : 'parse_word_explanation';
      let terminated = false;
      t.mock.method(PluginBackend.prototype, 'send', async function (this: PluginBackend, message: Parameters<PluginBackend['send']>[0], signal?: AbortSignal) {
        if (!terminated && message.type === 'operation' && message.operation === operation) {
          assert.equal(this.usable, true);
          terminated = true;
          // Dispose the real, already-started package process at the send boundary.
          // The actual send/receive error path is then exercised; no result is injected.
          this.end();
          await this[Symbol.asyncDispose]();
        }
        return originalSend.call(this, message, signal);
      });
      const id = randomUUID();
      await assert.rejects(explainDictionaryWord(f.models, manager, id, word), cause => {
        assert.ok(cause instanceof AiCommandError);
        const detail = cause.toJSON();
        assert.equal(detail.code, 'plugin_backend_exited');
        assert.equal(detail.packageKey, f.data.packageKey);
        assert.equal(detail.phase, phase);
        assert.equal(detail.operation, operation);
        assert.equal(typeof detail.transformRequestId, 'string');
        assert.equal('outcome' in detail, false);
        return true;
      });
      assert.equal(terminated, true);
      assert.equal(manager.active.size, 0);
      assert.equal(f.calls(), phase === 'prepare' ? 0 : 1);
      assert.equal(f.preparations(), phase === 'prepare' ? 0 : 1);
      const receipts = await f.store.query(db => db.get('select count(*) as n from plugin_operation_receipts'));
      assert.equal(BigInt(String(receipts?.n)), 0n);
      // An explicit retry is allowed to start a fresh real backend and model call.
      assert.deepEqual(await explainDictionaryWord(f.models, manager, id, word),
        {...explanation, providerId: model.providerId, modelId: model.modelId, modelRevision: model.revision});
      assert.equal(f.calls(), phase === 'prepare' ? 1 : 2);
    });
}

test('stopping the real backend after the model response prevents parse without repeating the model',
  {skip: actualPackage === undefined, timeout: 60_000}, async t => {
    const f = await actual(t), manager = new WordExplanationManager(f.store.modelTransforms());
    f.setReply(async () => {
      await f.service.shutdown();
      return response(JSON.stringify(explanation));
    });
    await assert.rejects(explainDictionaryWord(f.models, manager, randomUUID(), word), cause => {
      assert.ok(cause instanceof AiCommandError);
      assert.equal(cause.code(), 'plugin_model_transform_stopping');
      assert.equal('outcome' in cause.toJSON(), false);
      return true;
    });
    assert.equal(f.calls(), 1);
    assert.equal(f.preparations(), 1);
    assert.equal(manager.active.size, 0);
  });
