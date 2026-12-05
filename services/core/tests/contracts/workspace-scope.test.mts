// The visibility of an execution workspace is the package's to confirm (plan 5.18, fourth step,
// third slice). Core used to join the resource's own table inside its transaction to learn
// whether the session's resource was still usable. It now asks the package that provides the
// conversation's kind before the transaction — the package's operation takes the connection for
// its own transaction — and the transaction is then given the confirmed scope and checks Core's
// records alone. The stand-in for the package (package-kind-fixture.mts) answers as the
// package's operation does: with a conversation, the resource must still be usable. These
// contracts run no package: the original tests that archive a resource and assert the refusal
// of every tool need the package, and are gated on it.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {WorkspaceTools} from '../../src/agent/writing-submission/tools/workspace.mts';
import {PatchTools} from '../../src/agent/writing-submission/tools/patch.mts';
import {WritingSubmissionError} from '../../src/agent/writing-submission.mts';
import {confirmBoundWorkspace} from '../../src/agent/workspace-scope.mts';
import {kindsWith} from './package-kind-fixture.mts';
import {prepared, executionWorkspaces, WorkspaceError} from '../original/agent/writing-submission-original/workspace-original-fixture.mts';
import {sql} from '../original/runtime-plugins/project-role/workspace-original-sql.mts';

type Setup = Awaited<ReturnType<typeof prepared>>;
const denied = (cause: unknown) => cause instanceof executionWorkspaces.WorkspaceError && cause.code === 'Denied';
const entryRefused = (kind: WorkspaceError['kind']) => (cause: unknown) => cause instanceof WorkspaceError && cause.kind === kind;
/** Over a connection of the fixture's store, as an entry takes one. */
async function over<T>(store: Setup['f']['store'], read: (connection: Connection) => Promise<T>): Promise<T> {
  const guard = await store.connection();
  try {return await read(guard.raw);} finally {await guard.close();}
}
/** The resource's own state changes, by the statement the original workspace tests archive it with. */
const archive = (f: Setup['f']) => over(f.store, connection => connection.run(sql('input', 0), [f.manuscript]));
/** The same kind, provided by a package that confirms no scope at all: the answer the stand-in gives once the resource is no longer usable. */
const confirmingNothing = (store: Setup['f']['store']) => store.withSessionKinds(kindsWith(async () => {throw new PluginDeclaredError('unbound', 'the resource is no longer usable', {});}));

test('the scope is asked before the transaction; given it, the transaction checks Core\'s records alone', async t => {
  const {f, service, receipt, context, copy} = await prepared(t), approved = await service.approveWorkspace(copy);
  const binding = structuredClone(approved.binding), manifest = approved.lease.manifest();
  const scope = await confirmBoundWorkspace({store: f.store}, binding);
  await over(f.store, connection => executionWorkspaces.authorize(connection, binding, manifest, scope));
  // A scope about another resource is not this binding's.
  await assert.rejects(over(f.store, connection => executionWorkspaces.authorize(connection, binding, manifest, {resource: randomUUID()})), denied);
  await archive(f);
  // The entry refuses before its transaction, the way its transaction used to refuse inside it.
  await assert.rejects(confirmBoundWorkspace({store: f.store}, binding), denied);
  await assert.rejects(service.restoreWorkspace(receipt, context), entryRefused('Submission'));
  await assert.rejects(service.reviewWorkspace(receipt, context), entryRefused('Submission'));
  await assert.rejects(service.approveWorkspace(copy), entryRefused('Binding'));
  // Given a scope, the transaction no longer looks the resource up: Core's records are what it checks.
  await over(f.store, connection => executionWorkspaces.authorize(connection, binding, manifest, scope));
  // A record of Core's own still refuses inside the transaction.
  await over(f.store, connection => connection.run('update agent_conversations set archived=1 where id=?1', [f.conversation]));
  await assert.rejects(over(f.store, connection => executionWorkspaces.authorize(connection, binding, manifest, scope)), denied);
});

test('the tools are refused as soon as the resource is archived, before any transaction of their own', async t => {
  const {f, service, submission, copy} = await prepared(t); await service.approveWorkspace(copy);
  assert.equal((await WorkspaceTools.new(f.store, submission.record)).definitions().length, 2);
  assert.ok((await PatchTools.forSubmission(f.store, submission.record)) instanceof PatchTools);
  await archive(f);
  // The review tools are composed without their read; the patch tool is not composed at all, by the refusal its own read gave.
  assert.equal((await WorkspaceTools.new(f.store, submission.record)).definitions().length, 1);
  await assert.rejects(PatchTools.forSubmission(f.store, submission.record), cause => cause instanceof WritingSubmissionError && cause.kind === 'Unavailable');
});

test('a scope no package confirms is refused the same way, and a check no package can answer is a storage failure', async t => {
  const {f, service, submission, copy} = await prepared(t), approved = await service.approveWorkspace(copy);
  const refusing = confirmingNothing(f.store);
  await assert.rejects(confirmBoundWorkspace({store: refusing}, approved.binding), denied);
  assert.equal((await WorkspaceTools.new(refusing, submission.record)).definitions().length, 1);
  await assert.rejects(confirmBoundWorkspace({store: f.store.withSessionKinds(undefined)}, approved.binding),
    cause => cause instanceof executionWorkspaces.WorkspaceError && cause.code === 'Storage');
});
