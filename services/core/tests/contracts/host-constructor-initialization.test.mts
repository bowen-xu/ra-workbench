import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execute = promisify(execFile);

test('file spill adapter imports before its parent without a partially initialized base class', async () => {
  const adapter = new URL('../../src/agent/compaction-hook-spill/file.mts', import.meta.url).href;
  const store = new URL('../../src/agent/compaction-hook-spill/store.mts', import.meta.url).href;
  await execute(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    const {FileHookSpillStore} = await import(${JSON.stringify(adapter)});
    const {HookSpillStore} = await import(${JSON.stringify(store)});
    assert.equal(Object.getPrototypeOf(FileHookSpillStore.prototype), HookSpillStore.prototype);
    const value = new FileHookSpillStore('/synthetic-authorized-root');
    assert.ok(value instanceof HookSpillStore);
    assert.equal(value.recordPreview, HookSpillStore.prototype.recordPreview);
  `]);
});

test('shell base host imports without application adapters and keeps original scope identity', async () => {
  const host = new URL('../../src/agent/shell-tools/host.mts', import.meta.url).href;
  await execute(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    const {ShellHost} = await import(${JSON.stringify(host)});
    class Host extends ShellHost {
      async authorize() {}
      async launch() {return 'synthetic-process';}
    }
    const identity = {conversation_id:'conversation',turn_id:'turn',environment_id:'environment',lease_id:'lease'};
    assert.equal(await new Host().scope(identity), identity);
  `]);
});

for (const first of ['compaction-hook-spill.mts', 'compaction-hook-spill/file.mts',
  'compaction-hook-spill/native.mts', 'shell-tools.mts', 'shell-tools/workspace-host.mts']) {
  test(`fresh ${first} entry retains canonical constructors across the complete adapter graph`, async () => {
    const root = new URL('../../src/agent/', import.meta.url).href;
    await execute(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      const root = ${JSON.stringify(root)};
      await import(new URL(${JSON.stringify(first)}, root));
      const spill = await import(new URL('compaction-hook-spill.mts', root));
      const store = await import(new URL('compaction-hook-spill/store.mts', root));
      const file = await import(new URL('compaction-hook-spill/file.mts', root));
      const native = await import(new URL('compaction-hook-spill/native.mts', root));
      const shell = await import(new URL('shell-tools.mts', root));
      const host = await import(new URL('shell-tools/host.mts', root));
      const workspace = await import(new URL('shell-tools/workspace-host.mts', root));
      assert.equal(spill.HookSpillStore, store.HookSpillStore);
      assert.equal(Object.getPrototypeOf(file.FileHookSpillStore.prototype), store.HookSpillStore.prototype);
      assert.equal(Object.getPrototypeOf(native.NativeHookSpillStore.prototype), store.HookSpillStore.prototype);
      assert.equal(shell.ShellHost, host.ShellHost);
      assert.equal(Object.getPrototypeOf(workspace.WorkspaceShellHost.prototype), host.ShellHost.prototype);
    `], {timeout: 15_000});
  });
}
