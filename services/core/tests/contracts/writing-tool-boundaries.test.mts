import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {mkdir, writeFile, access} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import type {CompactionHookRequest} from '@research-assistant/agent-core/context/compaction-hooks';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {HookWorkspace} from '../../src/agent/compaction-hook-config/native/workspace.mts';
import {HookCommandError} from '../../src/agent/compaction-hook-process.mts';
import type {StopRequest} from '../../src/agent/stop-hook-process.mts';
import {ProcessRegistry} from '../../src/agent/process.mts';
import {WorkspaceShellHost} from '../../src/agent/shell-tools/workspace-host.mts';
import {GitWorkspaceService} from '../../src/agent/git.mts';
import {GitTools} from '../../src/agent/workspace-submission/tools/git.mts';
import {WorkspaceTools, READ_CHANGE} from '../../src/agent/workspace-submission/tools/workspace.mts';
import {Fixture, manifest} from '../original/agent/workspace/lease-fixture.mts';

for (const kind of ['compaction', 'stop'] as const) {
  for (const denied of [true, false]) {
    test(`${kind} awaits native and handler authorization before acquiring execution ownership (${denied ? 'native refusal' : 'handler refusal'})`, async () => {
      await using fixture = await Fixture.new();
      const store = await fixture.store(), lease = fixture.own(await store.create(manifest(), [{path: 'sections/main.tex', bytes: Buffer.from('user buffer')}]));
      const registry = new ProcessRegistry();
      await mkdir(fixture.join('protected'));
      const host = await WorkspaceShellHost.new(lease, registry, [fixture.join('protected')], () => undefined);
      const native = Promise.withResolvers<void>(), handler = Promise.withResolvers<void>();
      const nativeEntered = Promise.withResolvers<void>(), handlerEntered = Promise.withResolvers<void>();
      const calls: string[] = [];
      const workspace = await HookWorkspace.fromShellHost(host, async scope => {
        assert.deepEqual(scope, lease.manifest().identity); calls.push('native'); nativeEntered.resolve(); await native.promise;
      });
      assert.equal(workspace.directory, await lease.workingDirectory());
      const authorize = async () => {calls.push('handler'); handlerEntered.resolve(); await handler.promise;};
      const identity = lease.manifest().identity;
      const common = {conversation_id: identity.conversation_id, turn_id: identity.turn_id, model: {providerId: 'fixture', modelId: 'fixture', revision: null}};
      const process = WorkspaceShellHost.spec(workspace.directory, 'touch unauthorized-launch');
      const limits = {retainedBytes: 1024, executionTimeout: 1000, drainTimeout: 1000};
      const compaction: CompactionHookRequest = {...common, operation_id: randomUUID(), stage: 'sessionStartCompact', phase: 'manual'};
      const stop: StopRequest = {...common, target: {kind: 'stop'}, permission_mode: 'default', stop_hook_active: false, last_assistant_message: null};
      const pending = kind === 'compaction'
        ? workspace.launcher(authorize).launch(compaction, process, limits)
        : workspace.stopLauncher(authorize).launch(stop, process, limits);
      const rejected = assert.rejects(pending, HookCommandError);
      await nativeEntered.promise;
      assert.deepEqual(calls, ['native']); await lease.changes();
      if (denied) native.reject(new HookCommandError());
      else {
        native.resolve(); await handlerEntered.promise;
        assert.deepEqual(calls, ['native', 'handler']); await lease.changes();
        handler.reject(new HookCommandError());
      }
      await rejected;
      assert.deepEqual(calls, denied ? ['native'] : ['native', 'handler']);
      await lease.changes();
      await assert.rejects(access(join(workspace.directory, 'unauthorized-launch')), {code: 'ENOENT'});
      await assert.rejects(access(join(dirname(workspace.directory), 'execution.json')), {code: 'ENOENT'});
      await registry.shutdown();
    });
  }
}

test('Git tool log encodes shared SHA and timestamp DTOs from actual history', async () => {
  await using fixture = await Fixture.new();
  const git = promisify(execFile), directory = fixture.join('repository');
  await mkdir(directory);
  const service = new GitWorkspaceService(), repository = await service.initialize(directory);
  await writeFile(join(directory, 'main.tex'), 'synthetic manuscript');
  await git('git', ['-C', directory, 'add', '--', 'main.tex']);
  await git('git', ['-C', directory, '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', 'Synthetic manuscript']);
  const tools = new GitTools(service, repository), output = await tools.log(1n), expected = (await service.log(repository, 1))[0];
  assert.ok(expected); assert.equal(output.is_error, false);
  assert.deepEqual(decodeJsonValue(Buffer.from(output.content)), {commits: [{sha: expected.sha.asStr(), timestamp_unix_seconds: expected.timestamp_unix_seconds, subject: expected.subject}]});
  await writeFile(join(directory, 'main.tex'), 'modified manuscript');
  const status = decodeJsonValue(Buffer.from((await tools.status()).content));
  assert.ok(status !== null && typeof status === 'object' && !Array.isArray(status));
  assert.ok('entries' in status && Array.isArray(status.entries) && status.entries.length === 1);
});

test('workspace read decoder resolves the shared FileVersion schema with exact u64 values', () => {
  const version = {sha256: 'a'.repeat(64), byte_size: 18446744073709551615n, executable: false};
  const call = {namespace: null, rawArgumentsJson: null, callId: 'read', name: READ_CHANGE, arguments: {path: 'main.tex', before: version, after: null}};
  const parsed = WorkspaceTools.parseRead(call);
  assert.deepEqual(parsed.before, version);
  assert.throws(() => WorkspaceTools.parseRead({...call, arguments: {...call.arguments, before: {...version, unknown: true}}}));
});
