import assert from 'node:assert/strict';
import {test} from 'node:test';
import {run} from '../../src/app/bootstrap.mts';
import {activeCommandBindings} from '../../src/app/command-bindings.mts';
import type {DesktopBootstrapPlatform, DesktopBuilder, WindowDestroyedEvent} from '../../src/app/bootstrap-platform.mts';
import type {RuntimeComposition} from '../../src/app/runtime-plugins.mts';
import {agentCreateHistoryWait, subscribe, type WaitResourceTable} from '../../src/agent/history-wait-commands.mts';

class Table implements WaitResourceTable {
  private next = 0;
  private readonly values = new Map<number, object>();
  entries() {return this.values.entries();}
  add(value: object) {const id = this.next++; this.values.set(id, value); return id;}
  get(id: number) {return this.values.get(id);}
  take(id: number) {const value = this.values.get(id); this.values.delete(id); return value;}
}

test('registered production destruction callback cancels only the actual window resource table', async () => {
  const first = {resources: new Table(), windowResources: new Table()}, second = {resources: new Table(), windowResources: new Table()};
  const firstId = agentCreateHistoryWait(first), secondId = agentCreateHistoryWait(second);
  const firstWait = subscribe(first.resources, firstId), secondWait = subscribe(second.resources, secondId);
  assert.ok(firstWait && secondWait);
  const state: {handler?: (event: WindowDestroyedEvent) => void | Promise<void>; runtime?: RuntimeComposition} = {};
  const plugins: string[] = [], context = Symbol('synthetic framework context');
  const window = {resources: first.windowResources, emit() {}, show() {}, focus() {}};
  const builder: DesktopBuilder = {
    plugin(name) {plugins.push(name); return this;},
    onWindowEvent(handler) {state.handler = handler; return this;},
    setup(handler) {assert.equal(typeof handler, 'function'); return this;},
    // The renderer gets the active original bindings; the runtime plugin
    // operations stay behind `request_plugin_operation`.
    invokeHandler(bindings) {const names: readonly string[] = bindings.map(binding => binding.name); assert.equal(names.length, activeCommandBindings(process.platform).length); assert.equal(names.includes('list_runtime_manuscripts'), false); return this;},
    async build(value) {
      assert.equal(value, context);
      return {async run() {
        assert.ok(state.handler);
        await state.handler({kind: 'Other', window});
        assert.equal(firstWait.lifetime.aborted, false);
        await state.handler({kind: 'Destroyed', window});
        assert.equal(firstWait.lifetime.aborted, true);
        assert.equal(secondWait.lifetime.aborted, false);
        const late = subscribe(first.resources, agentCreateHistoryWait(first));
        assert.ok(late); assert.equal(late.lifetime.aborted, true);
        await state.handler({kind: 'Destroyed', window});
        assert.equal(secondWait.lifetime.aborted, false);
      }};
    },
  };
  const unexpectedSetup = async () => {throw new Error('this harness exercises the registered framework callback, not Core setup');};
  const platform: DesktopBootstrapPlatform = {
    runtimePluginPlatform: {protocol: {handle() {}}, resourceDirectory: async () => '/synthetic/unopened/resources',
      appDataDirectory: async () => '/synthetic/unopened/data', resolveAsset: async () => null,
      configuredHeaders: undefined, report() {},
    },
    defaultContext: () => context, defaultBuilder(runtime) {state.runtime = runtime; return builder;},
    configureDevelopmentContext: async value => value,
    createDevelopmentWindow: unexpectedSetup, installTerminationGuard: unexpectedSetup, installQuitMenu: unexpectedSetup,
    installOfficialUpdater: unexpectedSetup, startDevelopmentApiHost: unexpectedSetup,
  };
  try {
    await run(platform);
    assert.deepEqual(plugins, ['process', 'dialog', 'clipboard-manager', 'opener']);
  } finally {
    const runtime = state.runtime;
    if (runtime !== undefined) {await runtime.literatureTrace.shutdown(); await runtime.nativePreview.shutdown(); await runtime.catalog[Symbol.asyncDispose]();}
  }
});
