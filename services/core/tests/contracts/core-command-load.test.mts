import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('../../../../', import.meta.url));
for (const entry of ['agent/writing-discard-commands.mts', 'agent/writing-discard-commands/actions.mts', 'app/bootstrap.mts']) {
  test(`original command bindings and bootstrap cold-load after ${entry}`, async () => {
    const source = `
      import assert from 'node:assert/strict';
      await import(${JSON.stringify(new URL('../../src/' + entry, import.meta.url).href)});
      const {originalCommandBindings: bindings} = await import('./services/core/src/app/command-bindings.mts');
      const {run} = await import('./services/core/src/app/bootstrap.mts');
      // Workbench c54f796's frozen generate_handler inventory contains 528 commands.
      assert.equal(bindings.length, 528);
      assert.equal(new Set(bindings.map(binding => binding.name)).size, 528);
      assert.ok(bindings.every(binding => typeof binding.handler === 'function'));
      assert.equal(typeof run, 'function');
      const resource = await import('./services/core/src/agent/resource-management.mts');
      assert.equal(bindings.find(binding => binding.name === 'agent_save_mcp_configuration').handler, resource.agentSaveMcpConfiguration);
      const {Scope, Confirmation} = await import('./services/core/src/agent/writing-workspace-commands.mts');
      const {DiscardConfirmation} = await import('./services/core/src/agent/writing-discard-commands.mts');
      const {PreviewSerde} = await import('./services/core/src/agent/writing-discard-commands/actions.mts');
      const id = '84234517-a97b-4b08-9c9f-e4c21ef1b317';
      const binding = new Confirmation(new Scope(id, id, id, id), id, id, 'a'.repeat(64));
      const confirmation = new DiscardConfirmation(id, binding, 'synthetic', 'b'.repeat(64));
      const preview = {schemaVersion: 1, confirmation, review: {schemaVersion: 1, binding, changes: []}};
      const plainBinding = {scope: {conversationId: id, requestId: id, manuscriptId: id, contextSnapshotId: id}, turnId: id, leaseId: id, manifestHash: 'a'.repeat(64)};
      assert.deepEqual(JSON.parse(Buffer.from(PreviewSerde.encode(preview)).toString()), {
        schemaVersion: 1, confirmation: {operationId: id, binding: plainBinding, environmentId: 'synthetic', inventoryHash: 'b'.repeat(64)},
        review: {schemaVersion: 1, binding: plainBinding, changes: []},
      });
      process.stdout.write('original command entry ready');
    `;
    const result = await execute(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', source], {cwd: root, timeout: 45_000, maxBuffer: 128 * 1024});
    assert.equal(result.stdout, 'original command entry ready');
  });
}
