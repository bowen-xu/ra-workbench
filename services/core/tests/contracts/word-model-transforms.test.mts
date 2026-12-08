import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {WordExplanationManager, explainDictionaryWord, followUpDictionaryWord, input, followUpInput,
  type WordFollowUpRequest} from '../../src/ai/word-explanation.mts';
import {modelTransformSource, ModelTransformError} from '../../src/plugin-data/model-transforms.mts';
import {actual, actualPackage, capability, commandCode, explanation, legacyPackage, model, response, until, word} from './word-model-transforms-fixture.mts';

function followPayload(request: WordFollowUpRequest): JsonValue {
  return {context: {word: request.context.word.trim(), before: request.context.before, after: request.context.after},
    explanation: {translation: request.explanation.translation, explanation: request.explanation.explanation},
    messages: request.messages.map(message => ({role: message.role, text: message.text}))};
}

test('actual literature package prepares/parses the original bounded request without SQL receipts or an Agent session',
  {skip: actualPackage === undefined, timeout: 60_000}, async t => {
    const f = await actual(t), source = f.store.modelTransforms()!;
    const receiptCount = () => f.store.query(async db => BigInt(String((await db.get('select count(*) as n from plugin_operation_receipts'))?.n)));
    const before = await receiptCount();
    const conversationCount = () => f.store.query(async db => BigInt(String((await db.get('select count(*) as n from agent_conversations'))?.n)));
    const conversationsBefore = await conversationCount();
    const follow: WordFollowUpRequest = {context: word, explanation, messages: [{role: 'user', text: '为什么不是劳动？'}]};
    for (const [name, payload, expected] of [
      ['dictionary_explain', {...word, word: word.word.trim()}, input(word)],
      ['dictionary_follow_up', followPayload(follow), followUpInput(follow)],
    ] as const) {
      const binding = source.select(capability, name); assert.ok(binding);
      const prepared = await source.run(binding, 'prepare', payload);
      assert.deepEqual(prepared, expected);
      assert.equal(JSON.stringify(prepared), JSON.stringify(expected), 'complete prompt JSON bytes retain the old producer order');
    }
    const largeFollow: WordFollowUpRequest = {
      context: {word: 'work', before: '😀'.repeat(600), after: '😀'.repeat(600)},
      explanation: {translation: '译'.repeat(120), explanation: '说'.repeat(1000)},
      messages: Array.from({length: 15}, (_, index): WordFollowUpRequest['messages'][number] =>
        ({role: index % 2 === 0 ? 'user' : 'assistant', text: '😀'.repeat(index % 2 === 0 ? 1000 : 2000)})),
    };
    const oldLarge = followUpInput(largeFollow); assert.ok(Buffer.byteLength(JSON.stringify(oldLarge)) > 64 * 1024);
    const largeBinding = source.select(capability, 'dictionary_follow_up'); assert.ok(largeBinding);
    const largePrepared = await source.run(largeBinding, 'prepare', followPayload(largeFollow));
    assert.deepEqual(largePrepared, oldLarge); assert.equal(JSON.stringify(largePrepared), JSON.stringify(oldLarge));
    assert.equal(f.calls(), 0); assert.equal(await receiptCount(), before);
    const manager = new WordExplanationManager(source), id = randomUUID();
    const identity = {providerId: model.providerId, modelId: model.modelId, modelRevision: model.revision};
    assert.deepEqual(await explainDictionaryWord(f.models, manager, id, word), {...explanation, ...identity});
    f.setReply(async () => response(JSON.stringify({text: '这里的 work 是研究工作。'})));
    assert.deepEqual(await followUpDictionaryWord(f.models, manager, randomUUID(), follow), {text: '这里的 work 是研究工作。', ...identity});
    assert.equal(manager.active.size, 0); assert.equal(f.calls(), 2); assert.equal(f.preparations(), 2);
    // Completed IDs have the original in-memory reuse semantics, not a new durable model-call receipt.
    f.setReply(async () => response(JSON.stringify(explanation)));
    await explainDictionaryWord(f.models, manager, id, word); assert.equal(f.calls(), 3);
    assert.equal(await receiptCount(), before);
    const pluginBody = f.bodies[0]; assert.ok(isJsonObject(pluginBody));
    await explainDictionaryWord(f.models, new WordExplanationManager(), randomUUID(), word);
    const legacyBody = f.bodies.at(-1); assert.ok(isJsonObject(legacyBody));
    assert.deepEqual(pluginBody.input, legacyBody.input); assert.deepEqual(pluginBody.instructions, legacyBody.instructions);
    assert.deepEqual(pluginBody.tools, []);
    f.setReply(async () => response('{"translation":"only one field"}'));
    await assert.rejects(explainDictionaryWord(f.models, manager, randomUUID(), word), commandCode('invalid_response'));
    assert.equal(manager.active.size, 0); assert.equal(f.calls(), 5); assert.equal(await receiptCount(), before);
    assert.equal(await conversationCount(), conversationsBefore);
  });

test('actual selected package preserves old preflight, pre-cancel and in-flight model cancellation ownership',
  {skip: actualPackage === undefined, timeout: 60_000}, async t => {
    const f = await actual(t), manager = new WordExplanationManager(f.store.modelTransforms()), id = randomUUID();
    await manager.cancel(id);
    await assert.rejects(explainDictionaryWord(f.models, manager, id, {...word, word: ''}), commandCode('invalid_input'));
    await assert.rejects(explainDictionaryWord(f.models, manager, id, word), commandCode('canceled'));
    assert.equal(f.calls(), 0); assert.equal(f.preparations(), 0); assert.equal(manager.active.size, 0);
    const entered = Promise.withResolvers<void>(); let settled = false;
    f.setReply(sent => new Promise<Response>((_resolve, reject) => {
      const abort = () => {settled = true; reject(new DOMException('synthetic cancellation', 'AbortError'));};
      sent.signal.addEventListener('abort', abort, {once: true}); entered.resolve(); if (sent.signal.aborted) abort();
    }));
    const runningId = randomUUID(), running = explainDictionaryWord(f.models, manager, runningId, word);
    const rejected = assert.rejects(running, commandCode('canceled'));
    await entered.promise; assert.equal(manager.active.size, 1); await manager.cancel(runningId); await rejected;
    assert.equal(settled, true); assert.equal(manager.active.size, 0); assert.equal(f.calls(), 1);
  });

test('real runner barriers preserve prepare cancellation and release the manager before parse without its old abort signal',
  {skip: actualPackage === undefined, timeout: 60_000}, async t => {
    const f = await actual(t), entered = Promise.withResolvers<void>(); let drained = false;
    // Delay the real service call at its existing runner boundary; no plugin or model result is replaced.
    const preparing = modelTransformSource([f.data], true, async call => {
      assert.equal(call.phase, 'prepare'); assert.ok(call.signal); entered.resolve();
      await new Promise<void>(resolve => {
        const abort = () => {drained = true; resolve();};
        call.signal!.addEventListener('abort', abort, {once: true}); if (call.signal!.aborted) abort();
      });
      return f.service.runModelTransform(call);
    });
    const manager = new WordExplanationManager(preparing), id = randomUUID();
    const pending = explainDictionaryWord(f.models, manager, id, word), canceled = assert.rejects(pending, commandCode('canceled'));
    await entered.promise; assert.equal(manager.active.size, 1); await manager.cancel(id); await canceled;
    assert.equal(drained, true); assert.equal(manager.active.size, 0); assert.equal(f.preparations(), 0); assert.equal(f.calls(), 0);
    const parseEntered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    t.after(() => {release.resolve();});
    const parsing = modelTransformSource([f.data], true, async call => {
      if (call.phase === 'parse') {assert.equal(call.signal, undefined); parseEntered.resolve(); await release.promise;}
      return f.service.runModelTransform(call);
    });
    const parseManager = new WordExplanationManager(parsing), parseId = randomUUID();
    const result = explainDictionaryWord(f.models, parseManager, parseId, word);
    await parseEntered.promise; assert.equal(parseManager.active.size, 0); await parseManager.cancel(parseId);
    release.resolve(); assert.deepEqual(await result, {...explanation, providerId: model.providerId, modelId: model.modelId, modelRevision: model.revision});
    assert.equal(f.calls(), 1);
    let waiting = 0;
    const occupied = modelTransformSource([f.data], true, async call => {
      assert.ok(call.signal); waiting++;
      await new Promise<void>(resolve => {
        const abort = () => resolve(); call.signal!.addEventListener('abort', abort, {once: true}); if (call.signal!.aborted) abort();
      });
      return f.service.runModelTransform(call);
    });
    const shared = new WordExplanationManager(occupied), ids = Array.from({length: 4}, () => randomUUID());
    t.after(async () => {for (const requestId of ids) await shared.cancel(requestId);});
    const follow: WordFollowUpRequest = {context: word, explanation, messages: [{role: 'user', text: '为什么？'}]};
    const canceledOwners = ids.map((requestId, index) => assert.rejects(index % 2 === 0
      ? explainDictionaryWord(f.models, shared, requestId, word)
      : followUpDictionaryWord(f.models, shared, requestId, follow), commandCode('canceled')));
    await until(() => waiting === 4); assert.equal(shared.active.size, 4);
    await assert.rejects(explainDictionaryWord(f.models, shared, randomUUID(), word), commandCode('temporary_unavailable'));
    await assert.rejects(followUpDictionaryWord(f.models, shared, ids[0]!, follow), commandCode('temporary_unavailable'));
    for (const requestId of ids) await shared.cancel(requestId);
    await Promise.all(canceledOwners); assert.equal(shared.active.size, 0); assert.equal(f.calls(), 1);
  });

test('actual fixed inventory treats incomplete/conflicting transforms as refusal; complete empty inventory retains legacy behavior',
  {skip: actualPackage === undefined, timeout: 60_000}, async t => {
    const f = await actual(t), runner = f.service.runModelTransform.bind(f.service);
    for (const [data, complete, expected] of [
      [[f.data], false, 'plugin_model_transform_unavailable'],
      [[f.data, {...f.data, packageKey: 'b'.repeat(64), pluginId: 'second-provider'}], true, 'plugin_model_transform_ambiguous'],
    ] as const) {
      const manager = new WordExplanationManager(modelTransformSource(data, complete, runner));
      await assert.rejects(explainDictionaryWord(f.models, manager, randomUUID(), word), commandCode(expected));
      assert.equal(manager.active.size, 0); assert.equal(f.calls(), 0); assert.equal(f.preparations(), 0);
    }
    const absent = modelTransformSource([], true, async () => {throw new Error('absent transform must not run');});
    assert.equal(absent.select(capability, 'dictionary_explain'), null);
    await explainDictionaryWord(f.models, new WordExplanationManager(absent), randomUUID(), word);
    assert.equal(f.calls(), 1);
    const unrelated = {...f.data, packageKey: 'c'.repeat(64), pluginId: 'unrelated-provider',
      modelTransforms: f.data.modelTransforms!.map(item => ({...item, capability: 'unrelated.word'}))};
    assert.equal(modelTransformSource([unrelated], true, runner).select(capability, 'dictionary_explain'), null);
    const isolated = modelTransformSource([unrelated, f.data], true, runner).select(capability, 'dictionary_explain');
    assert.equal(isolated?.packageKey, f.data.packageKey); assert.equal(isolated?.capability, capability);
    const forged = {...f.store.modelTransforms()!.select(capability, 'dictionary_explain')!};
    await assert.rejects(f.store.modelTransforms()!.run(forged, 'prepare', {}),
      cause => cause instanceof ModelTransformError && cause.code === 'plugin_model_transform_unavailable');
  });

test('the frozen old literature package attaches without a transform declaration and uses the original prompt/model path',
  {skip: legacyPackage === undefined, timeout: 60_000}, async t => {
    const f = await actual(t, legacyPackage, true), source = f.store.modelTransforms(); assert.ok(source);
    assert.equal(source.select(capability, 'dictionary_explain'), null); assert.equal(source.select(capability, 'dictionary_follow_up'), null);
    const manager = new WordExplanationManager(source);
    assert.deepEqual(await explainDictionaryWord(f.models, manager, randomUUID(), word),
      {...explanation, providerId: model.providerId, modelId: model.modelId, modelRevision: model.revision});
    f.setReply(async () => response(JSON.stringify({text: '旧包原追问'})));
    const follow: WordFollowUpRequest = {context: word, explanation, messages: [{role: 'user', text: '为什么？'}]};
    assert.equal((await followUpDictionaryWord(f.models, manager, randomUUID(), follow)).text, '旧包原追问');
    assert.equal(f.calls(), 2); assert.equal(manager.active.size, 0); assert.equal(f.preparations(), 2);
  });
