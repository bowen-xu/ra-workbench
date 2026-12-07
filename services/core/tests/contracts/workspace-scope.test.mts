// The visibility of an execution workspace is the package's to confirm (plan 5.18, fourth step,
// third slice). Core used to join the resource's own table inside its transaction to learn
// whether the session's resource was still usable. It now asks the package that provides the
// conversation's kind before the transaction — the package's operation takes the connection for
// its own transaction — and the transaction is then given the confirmed scope and checks Core's
// records alone. The stand-in for the package (package-kind-fixture.mts) answers as the
// package's operation does: with a conversation, the resource must still be usable. These
// contracts run no package: the original tests that archive a resource and assert the refusal
// of every tool need the package, and are gated on them.
// The scope of work Core already admitted on a resource — a change set applied, rolled back or
// undone — is confirmed the same way (fourth slice). No conversation is named: the conversation
// that asked for the work may be archived or unbound by then, and the work outlives it. The two
// reads of a change set's baseline stay two tiers — a new admission still needs the submission,
// the conversation and the binding; admitted work needs the change set and its application — so a
// detached conversation keeps admitted work going and refuses new admissions, as the original
// file-ownership and discovery tests state with the package. The stand-in answers as the package's
// operation does: work Core admits to needs the resource still usable. No file is applied to disk
// here: the original tests that apply one need the package.
import {test, type TestContext} from 'node:test';
import './workspace-directory.test.mts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {WorkspaceTools} from '../../src/agent/writing-submission/tools/workspace.mts';
import {PatchTools} from '../../src/agent/writing-submission/tools/patch.mts';
import {WritingSubmissionError, WritingSubmissionService} from '../../src/agent/writing-submission.mts';
import {AgentSessionService} from '../../src/agent/service.mts';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import * as applications from '../../src/agent/repository/proposal-applications.mts';
import * as changeSets from '../../src/agent/repository/change-sets.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/catalog.mts';
import * as delivery from '../../src/agent/writing-delivery-commands.mts';
import {start as startTurn} from '../original/agent/command-tail-original/writing-delivery-fixture.mts';
import {sqlText} from '../original/sqlite-values.mts';
import {confirmAdmitted, confirmBoundWorkspace} from '../../src/agent/workspace-scope.mts';
import {KIND, kindsWith, scopeKinds, confirmedScope} from './package-kind-fixture.mts';
import {prepared, executionWorkspaces, WorkspaceError, fixtureWithObjects, existing, discovery, undoDiscovery, CommandError, sqlCount, Scope} from '../original/agent/writing-submission-original/workspace-original-fixture.mts';
import {sql} from '../original/runtime-plugins/project-role/workspace-original-sql.mts';
import {ContextSourceProviders} from '../../src/agent/context-session/source-providers.mts';
import {listDirectories, readDirectory, changeIn} from '../../src/agent/context-session/workspace.mts';
import {CatalogCommandError} from '../../src/agent/catalog-commands.mts';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import * as trust from '../../src/agent/instruction-trust-commands.mts';
import * as trustRepository from '../../src/agent/repository/instruction-trust.mts';
import * as git from '../../src/agent/git-commands.mts';
import {searchResources} from '../../src/agent/context-session/index.mts';
import {Error as ContextSessionError} from '../../src/agent/context-session/error.mts';
import * as contextSources from '../../src/agent/context-session/sources.mts';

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

/** The fixture's store, recording every scope check Core asks of the stand-in and every connection Core takes for it. */
function watched(f: Setup['f']): {store: Setup['f']['store']; asks: unknown[]; connections: () => number} {
  const asks: unknown[] = []; let connections = 0;
  const store = f.store.withSessionKinds(scopeKinds(f.store, payload => {asks.push(payload);})), connect = store.connection.bind(store);
  store.connection = async () => {connections++; return connect();};
  return {store, asks, connections: () => connections};
}
const resourceOf = (f: Setup['f']): string => f.manuscript;
/** A change set with an application begun for it, over a store that records every scope check Core asks of the stand-in. */
async function begun(t: TestContext) {
  const f = await fixtureWithObjects(t), original = await existing(f, false), resource = resourceOf(f), {store, asks} = watched(f);
  return {f, asks, original, resource, request: {manuscriptId: resource, buffers: []}, store, service: WritingSubmissionService.fromAppStore(store)};
}
/** The turn of a prepared workspace, as the delivery commands name it, with its start recorded among the conversation's items. */
async function startedTurn(setup: Awaited<ReturnType<typeof prepared>>) {
  const {f, submission, receipt, context} = setup, turn = {scope: new Scope(f.conversation, receipt.request_id, resourceOf(f), context), turnId: submission.record.turn_id};
  await over(f.store, db => startTurn(db, turn));
  return turn;
}
/** What Core asks about work it admitted to: the resource alone, and that the work was admitted. */
const admitted = (resource: string) => ({conversationId: null, resourceId: resource, submission: null, admitted: true});
/** The statements the original file-ownership test detaches a conversation with: archived, then unbound. */
const detach = (f: Setup['f']) => over(f.store, async connection => {
  await connection.run('update agent_conversations set archived=1 where id=?1', [f.conversation]);
  await connection.run('delete from agent_conversation_bindings where conversation_id=?1', [f.conversation]);
});
/** An entry over a change set's own refusal of a scope the package does not confirm; a listing command's. */
const unconfirmed = (cause: unknown) => cause instanceof WorkspaceError && cause.kind === 'Binding';
const refused = (kind: string) => (cause: unknown) => cause instanceof CommandError && cause.kind === kind;
/** The trust settings' own refusal of a scope the package does not confirm, as the command maps it. */
const trustUnavailable = (cause: unknown) => cause instanceof trust.TrustCommandError && cause.kind === 'Unavailable';
/** A Git command's refusal, by its own kind. */
const gitRefused = (kind: git.GitVersionError['kind']) => (cause: unknown) => cause instanceof git.GitVersionError && cause.kind === kind;

test('work already admitted continues once its conversation is archived and unbound; a new admission is refused by Core\'s records', async t => {
  const {f, asks, original, resource, service, request} = await begun(t);
  await detach(f); asks.length = 0;
  const found = await service.findProposalApplication(original.conversation, original.manuscript, original.proposal);
  assert.equal(found?.status, 'applying');
  assert.deepEqual(await service.readProposalApplication(original.conversation, original.manuscript, original.proposal, original.operation), found);
  await service.resumeProposalApplication(original, request);
  // Each entry asked once, about the resource and no conversation.
  assert.deepEqual(asks, [1, 2, 3].map(() => admitted(resource)), 'an entry did not ask the package exactly once, about the resource alone');
  // A new admission needs the conversation's own records, which the transaction still checks.
  for (const admission of [() => service.beginProposalApplication(original.conversation, original.proposal, randomUUID(), request),
    () => service.preflightProposal(original.conversation, original.proposal, request)]) await assert.rejects(admission(), unconfirmed);
  assert.deepEqual(asks.slice(3), [admitted(resource), admitted(resource)], 'a refused admission did not ask the package exactly once');
  assert.equal((await service.findProposalApplication(original.conversation, original.manuscript, original.proposal))?.status, 'applying');
});

test('an archived resource refuses every entry before its transaction, by the package\'s answer; given an earlier answer, the transaction reads Core\'s records alone', async t => {
  const {f, store, asks, original, resource, service, request} = await begun(t);
  const earlier = await confirmAdmitted({store}, KIND, resource);
  await archive(f); asks.length = 0;
  const entries = [() => service.findProposalApplication(original.conversation, original.manuscript, original.proposal),
    () => service.readProposalApplication(original.conversation, original.manuscript, original.proposal, original.operation),
    () => service.beginProposalApplication(original.conversation, original.proposal, randomUUID(), request),
    () => service.preflightProposal(original.conversation, original.proposal, request)];
  for (const entry of entries) await assert.rejects(entry(), unconfirmed);
  for (const list of [discovery, undoDiscovery]) await assert.rejects(list.list(store, {manuscriptId: resource, after: null, limit: 64}), refused('Denied'));
  assert.deepEqual(asks, Array.from({length: entries.length + 2}, () => admitted(resource)), 'an entry did not ask the package exactly once, about the resource alone');
  await assert.rejects(confirmAdmitted({store}, KIND, resource), denied);
  // Given the answer Core had before the resource was archived, the transaction does not look the resource up: the admitted work is read by
  // Core's own records, and so is the change set of a conversation that is still its own. A scope about another resource is not this change set's.
  const other = {resource: randomUUID()};
  await over(f.store, async connection => {
    assert.equal((await applications.readIn(connection, original, earlier)).status, 'applying');
    assert.equal(typeof (await changeSets.readFileOperationIn(connection, original.conversation, original.manuscript, original.proposal, earlier)).id, 'string');
    assert.equal(typeof (await changeSets.readIn(connection, original.conversation, original.manuscript, original.proposal, earlier)).id, 'string');
    await assert.rejects(changeSets.readFileOperationIn(connection, original.conversation, original.manuscript, original.proposal, other), denied);
  });
});

test('the listing asks once for the resource, names no conversation, and keeps the page once the conversation is deleted', async t => {
  const {f, store, asks, original, resource} = await begun(t);
  const list = {manuscriptId: resource, after: null, limit: 64};
  const initial = await discovery.list(store, list);
  const [item] = initial.items;
  assert.ok(item !== undefined && item.application.kind === 'state', 'the application is not listed');
  assert.equal(item.application.status, 'applying');
  assert.deepEqual([item.application.scope.conversationId, item.application.scope.operationId], [original.conversation, original.operation]);
  assert.deepEqual(await undoDiscovery.list(store, list), {...initial, items: [], nextCursor: null});
  assert.deepEqual(asks.splice(0), [admitted(resource), admitted(resource)], 'a listing did not ask the package exactly once, about the resource alone');
  // The conversation is archived and unbound, then bound again and deleted through Core's catalog, as the original discovery test deletes it: the page is the one it was.
  await detach(f);
  assert.deepEqual(await discovery.list(store, list), initial);
  await over(f.store, connection => connection.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,?2,?3)', [f.conversation, KIND, resource]));
  const [row] = await over(f.store, connection => connection.all('select title,durable_count from agent_conversations where id=?1', [f.conversation]));
  assert.ok(row !== undefined); const count = row['durable_count'];
  assert.ok(typeof count === 'bigint' || typeof count === 'number' && Number.isSafeInteger(count));
  await SqliteConversationCatalog.fromAppStore(f.store).delete({request_id: randomUUID(), conversation_id: ConversationId.fromUuid(f.conversation),
    binding: {kind: KIND, resourceId: resource}, expected_title: sqlText(String(row['title'])), expected_durable_count: BigInt(count), force: true});
  await over(f.store, async connection => {for (const table of ['agent_conversations', 'agent_submissions', 'agent_execution_workspaces']) assert.equal(await sqlCount(connection, `select count(*) from ${table}`), 0n);});
  assert.deepEqual(await discovery.list(store, list), initial);
  assert.deepEqual(asks.splice(0), [admitted(resource), admitted(resource)]);
  // A resource the package does not have is denied, as the command's own lookup of the resource refused it.
  const unknown = randomUUID();
  await assert.rejects(discovery.list(store, {...list, manuscriptId: unknown}), refused('Denied'));
  assert.deepEqual(asks.splice(0), [admitted(unknown)]);
  // A check no package can answer is not a denial.
  await assert.rejects(discovery.list(f.store.withSessionKinds(undefined), list), refused('Unavailable'));
});

test('startup recovery settles Core\'s records of an archived resource, asking no package', async t => {
  const {f, store, asks, original} = await begun(t);
  await archive(f); asks.length = 0;
  // The service used to fail to start here, its recovery transaction refused by the archived resource.
  const sessions = await AgentSessionService.fromAppStore(store);
  try {
    assert.equal((await over(f.store, connection => applications.readRecordIn(connection, original.proposal, original.operation))).status, 'recovery_required');
    assert.deepEqual(asks, [], 'the recovery asked a package');
  } finally {await sessions.shutdown();}
});

test('the delivery listing asks once about the resource alone, lists by Core\'s records, and lists nothing — with no connection — for a resource the package does not confirm', async t => {
  const setup = await prepared(t), {f} = setup, {store, asks, connections} = watched(f), turn = await startedTurn(setup), resource = resourceOf(f), request = {manuscriptId: resource, after: null, limit: 64};
  const page = await delivery.list(store, request);
  assert.deepEqual(page.items.map(item => [item.scope.conversationId, item.turnId]), [[f.conversation, turn.turnId]]);
  assert.deepEqual(asks.splice(0), [admitted(resource)]);
  // The conversation's own records still decide inside the transaction: archived, its deliveries are not listed.
  await over(f.store, connection => connection.run('update agent_conversations set archived=1 where id=?1', [f.conversation]));
  assert.deepEqual(await delivery.list(store, request), {...page, items: [], nextCursor: null});
  await over(f.store, connection => connection.run('update agent_conversations set archived=0 where id=?1', [f.conversation]));
  assert.deepEqual(asks.splice(0), [admitted(resource)]);
  // A resource the package does not confirm lists nothing and takes no connection: the page an archived resource always gave.
  await archive(f);
  const before = connections();
  assert.deepEqual(await delivery.list(store, request), {...page, items: [], nextCursor: null});
  assert.equal(connections(), before);
  assert.deepEqual(asks.splice(0), [admitted(resource)]);
  // A check no package can answer is not an empty page.
  await assert.rejects(delivery.list(f.store.withSessionKinds(undefined), request), refused('Unavailable'));
});

test('the delivery acknowledgement asks once before its first connection; a resource the package does not confirm is denied and nothing is settled', async t => {
  const setup = await prepared(t), {f, receipt} = setup, {store, asks} = watched(f), turn = await startedTurn(setup);
  await archive(f); asks.length = 0;
  await assert.rejects(delivery.acknowledge(store, turn), refused('Denied'));
  assert.deepEqual(asks.splice(0), [admitted(resourceOf(f))]);
  assert.equal((await over(f.store, connection => connection.get('select settled from writing_agent_file_deliveries where conversation_id=?1 and request_id=?2', [f.conversation, receipt.request_id])))?.settled, 0);
  await assert.rejects(delivery.acknowledge(f.store.withSessionKinds(undefined), turn), refused('Unavailable'));
});

test('the running proof asks about the resource after the conversation\'s scope, in the one function both paths go through; the review history reads Core\'s records alone', async t => {
  const setup = await prepared(t), {f, service, copy} = setup;
  await service.approveWorkspace(copy); await copy.lease[Symbol.asyncDispose]();
  const {store, asks} = watched(f), turn = await startedTurn(setup);
  assert.equal(await delivery.verifyRunning(store, turn, randomUUID()), delivery.RunningProof.Empty);
  assert.deepEqual(asks.splice(0), [{conversationId: f.conversation, resourceId: resourceOf(f), submission: null}, admitted(resourceOf(f))]);
  // Over a connection of its own, the history of a workspace's reviews no longer looks the resource up.
  await archive(f);
  assert.equal((await over(f.store, connection => executionWorkspaces.history.list(connection, f.conversation, resourceOf(f), null, 10))).entries.length, 1);
});

test('instruction trust asks once about the resource alone; archived, it is unavailable without a connection and keeps what was granted', async t => {
  const setup = await prepared(t), {f} = setup, {store, asks, connections} = watched(f), resource = resourceOf(f);
  const untrusted = await trust.read(store, resource);
  assert.equal(untrusted.granted, false); assert.equal(untrusted.revision, 0n); assert.equal(untrusted.rootMatches, false);
  assert.deepEqual(asks.splice(0), [admitted(resource)]);
  const root = join(f.store.manuscriptDirectory(), resource, 'source');
  await mkdir(root, {recursive: true}); await writeFile(join(root, 'main.tex'), 'replacement');
  await trust.update(store, {manuscriptId: resource, expectedRevision: 0n, granted: true});
  assert.deepEqual(asks.splice(0), [admitted(resource)]);
  const granted = await trust.read(store, resource);
  assert.equal(granted.granted, true); assert.equal(granted.revision, 1n); assert.equal(granted.rootMatches, true);
  assert.deepEqual(asks.splice(0), [admitted(resource)]);
  // Archived: refused before any connection, and what was granted is kept.
  await archive(f);
  const before = connections();
  await assert.rejects(trust.read(store, resource), trustUnavailable);
  await assert.rejects(trust.update(store, {manuscriptId: resource, expectedRevision: 1n, granted: false}), trustUnavailable);
  assert.equal(connections(), before);
  assert.deepEqual(asks.splice(0), [admitted(resource), admitted(resource)]);
  // What was granted is kept; read through the repository itself, with the scope by hand.
  assert.equal((await over(f.store, connection => trustRepository.read(connection, resource, confirmedScope(resource))))?.granted, true);
  // A check no package can answer is not the answer about the scope.
  await assert.rejects(trust.read(f.store.withSessionKinds(undefined), resource), trustUnavailable);
});

test('the Git version listing asks once about the resource alone; a resource the package does not confirm is not found, with no connection', async t => {
  const setup = await prepared(t), {f} = setup, {store, asks, connections} = watched(f), resource = resourceOf(f);
  // The source has no repository; the entry stops where it always did, after the one ask (the
  // service's classification of a synthetic path is its own, and not what this contract pins).
  await assert.rejects(git.listVersions(store, {manuscriptId: resource, limit: null}), (cause: unknown) => cause instanceof git.GitVersionError);
  assert.deepEqual(asks.splice(0), [admitted(resource)]);
  // Archived or unknown: the package's own answer refuses the entry before any connection.
  await archive(f);
  const before = connections();
  await assert.rejects(git.listVersions(store, {manuscriptId: resource, limit: null}), gitRefused('ManuscriptNotFound'));
  await assert.rejects(git.listBranches(store, resource), gitRefused('ManuscriptNotFound'));
  assert.equal(connections(), before);
  assert.deepEqual(asks.splice(0), [admitted(resource), admitted(resource)]);
  const unknown = randomUUID();
  await assert.rejects(git.listVersions(store, {manuscriptId: unknown, limit: null}), gitRefused('ManuscriptNotFound'));
  assert.deepEqual(asks.splice(0), [admitted(unknown)]);
  // A check no package can answer is not "not found".
  await assert.rejects(git.listVersions(f.store.withSessionKinds(undefined), {manuscriptId: unknown, limit: null}), gitRefused('GitUnavailable'));
});

test('the context directory asks the manuscript package its declared question; a kind no package declares reads as before', async t => {
  const f = await fixtureWithObjects(t), other = randomUUID(), marker = 'Served by the package';
  const asked: unknown[] = [];
  const {providers} = ContextSourceProviders.new([{pluginId: 'synthetic', packageKey: 'c'.repeat(64),
    contextSources: [{kind: 'manuscript', directory: 'list_context_manuscripts', directoryCapability: 'writing.project-files'}]}],
  async read => {asked.push(read.question); const question = (read.question as {question?: string} | undefined)?.question;
    if (question === 'list') return {manuscripts: [{id: other, title: marker}]};
    const id = (read.question as {id?: string}).id;
    return id === f.manuscript || id === other ? {manuscripts: [{id, title: marker}]} : {manuscripts: []};});
  const store = f.store.withContextSourceProviders(providers!);
  // The ask replaces the read: the package's list is all Core serves, and the bound
  // manuscript's title is the package's answer, not the joined row.
  assert.deepEqual((await listDirectories(store)).map(row => [row.manuscriptId, row.title]), [[other, marker]]);
  const bound = await readDirectory(store, f.conversation);
  assert.equal(bound?.manuscriptId, f.manuscript); assert.equal(bound?.title, marker);
  // A change asks before the transaction: present, it swaps and returns the ask's title.
  const guard = await f.store.connection();
  try {const watermark = BigInt((await guard.raw.get('select durable_count from agent_conversations where id=?1', [f.conversation]) as {durable_count: bigint | number}).durable_count);
    const change = await changeIn(guard.raw, {conversationId: f.conversation, expectedDirectoryId: f.manuscript, directoryId: other}, watermark, f.root, question => providers!.question('manuscript', 'directory', question));
    assert.equal(change?.manuscriptId, other); assert.equal(change?.title, marker);
    const bindings = await guard.raw.all("select resource_id from agent_conversation_bindings where conversation_id=?1 and resource_kind='manuscript'", [f.conversation]);
    assert.deepEqual(bindings.map(row => String(row.resource_id)), [other]);
    // Gone by the package's answer: not found, and nothing bound.
    await assert.rejects(changeIn(guard.raw, {conversationId: f.conversation, expectedDirectoryId: other, directoryId: randomUUID()}, watermark, f.root,
      question => providers!.question('manuscript', 'directory', question)), error => error instanceof CatalogCommandError && error.kind === 'NotFound');
    assert.deepEqual((await guard.raw.all("select resource_id from agent_conversation_bindings where conversation_id=?1 and resource_kind='manuscript'", [f.conversation])).map(row => String(row.resource_id)), [other]);
  } finally {await guard.close();}
  // The questions were exactly the directory ones: the list, the bound read,
  // the change's pre-transaction check and its result, and the refused change.
  assert.deepEqual(asked.map(question => (question as {question?: string}).question), ['list', 'title', 'title', 'title', 'title']);
  // Without a provider the kind reads as before: Core's own active rows.
  const plain = await listDirectories(f.store);
  assert.deepEqual(plain.map(row => row.manuscriptId), [f.manuscript]);
  // A kind whose provider declares no question still reads as before.
  const silent = ContextSourceProviders.new([{pluginId: 'synthetic', packageKey: 'c'.repeat(64),
    contextSources: [{kind: 'manuscriptFile', operation: 'read_context_source', capability: 'writing.project-files'}]}], async () => null).providers;
  assert.deepEqual((await listDirectories(f.store.withContextSourceProviders(silent!))).map(row => row.manuscriptId), [f.manuscript]);
});

const uuidOf = (digit: string) => `${digit.repeat(8)}-0000-4000-8000-${digit.repeat(12)}`;
/** The rows of the three kinds the resource search reads, each of a state the
 * search keeps out beside it. Every title carries the word the query names. */
async function searchedRows(store: Setup['f']['store']): Promise<void> {
  const at = '2026-12-01T00:00:00.000Z', sha = 'a'.repeat(64);
  await over(store, async db => {
    await db.run("insert into research_projects(id,title,summary,created_at) values(?1,'Search','synthetic',?2)", [uuidOf('4'), at]);
    await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?2,'application/pdf',8,?3)", [sha, `aa/${sha}`, at]);
    const item = (id: string, title: string, updated: string, trashed = false) => db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at,trashed_at) values(?1,'journalArticle',?2,?3,?3,?4)",
      [id, title, updated, trashed ? updated : null]);
    const attachment = (id: string, item_: string, name: string, kind = 'pdf') => db.run("insert into attachments(id,item_id,content_sha256,display_name,attachment_kind,created_at) values(?1,?2,?3,?4,?5,?6)",
      [id, item_, sha, name, kind, at]);
    // Papers: the newer item first, its attachments by identity; the trash and an item without a PDF are left out.
    await item('item-cliffs', 'Quokka cliffs', '2026-12-03T00:00:00.000Z'); await attachment('att-cliffs-b', 'item-cliffs', 'cliffs (2).pdf'); await attachment('att-cliffs-a', 'item-cliffs', 'cliffs.pdf');
    await item('item-sea', 'QUOKKA at sea', '2026-12-02T00:00:00.000Z'); await attachment('att-sea', 'item-sea', 'sea.pdf');
    await item('item-bin', 'Quokka in the bin', '2026-12-04T00:00:00.000Z', true); await attachment('att-bin', 'item-bin', 'bin.pdf');
    await item('item-nopdf', 'Quokka without a PDF', '2026-12-04T00:00:00.000Z'); await attachment('att-nopdf', 'item-nopdf', 'page.html', 'html');
    // Sixty-two more: the search keeps sixty of a kind, the newer first and by attachment identity (text order) among equals.
    for (let index = 0; index < 62; index += 1) {const n = String(index).padStart(2, '0'); await item(`item-many-${n}`, `Platypus ${n}`, '2026-12-01T00:00:00.000Z'); await attachment(`att-many-${n}`, `item-many-${n}`, 'many.pdf');}
    await db.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Quokka notes',?2,?2)", [uuidOf('a'), at]);
    await db.run("insert into note_pages(id,title,status,created_at,updated_at) values(?1,'Quokka archived','archived',?2,?2)", [uuidOf('c'), at]);
    const manuscript = (id: string, title: string, status: string) => db.run("insert into manuscripts(id,project_id,title,status,created_at,updated_at) values(?1,?2,?3,?4,?5,?5)", [id, uuidOf('4'), title, status, at]);
    const file = (manuscript: string, path: string, kind: string) => db.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,?3,8,?4,?5)", [manuscript, path, kind, sha, at]);
    // Files: the search reads text, bibliography and style files of an active manuscript, by path.
    await manuscript(uuidOf('b'), 'Quokka manuscript', 'active');
    for (const [path, kind] of [['refs.bib', 'bib'], ['main.tex', 'tex'], ['notes.md', 'other'], ['chapters/quokka.tex', 'tex'], ['logo.png', 'image']] as const) await file(uuidOf('b'), path, kind);
    await manuscript(uuidOf('e'), 'Quokka draft', 'archived'); await file(uuidOf('e'), 'main.tex', 'tex');
  });
}
const SEARCHED: contextSources.Selection[] = [
  {resource: {kind: 'paper', resourceId: 'item-cliffs', attachmentId: 'att-cliffs-a', pageIndex: null}, label: 'Quokka cliffs · cliffs.pdf'},
  {resource: {kind: 'paper', resourceId: 'item-cliffs', attachmentId: 'att-cliffs-b', pageIndex: null}, label: 'Quokka cliffs · cliffs (2).pdf'},
  {resource: {kind: 'paper', resourceId: 'item-sea', attachmentId: 'att-sea', pageIndex: null}, label: 'QUOKKA at sea · sea.pdf'},
  {resource: {kind: 'note', resourceId: uuidOf('a')}, label: '笔记 · Quokka notes'},
  {resource: {kind: 'manuscriptFile', resourceId: uuidOf('b'), path: 'chapters/quokka.tex'}, label: 'Quokka manuscript · chapters/quokka.tex'},
  {resource: {kind: 'manuscriptFile', resourceId: uuidOf('b'), path: 'main.tex'}, label: 'Quokka manuscript · main.tex'},
  {resource: {kind: 'manuscriptFile', resourceId: uuidOf('b'), path: 'refs.bib'}, label: 'Quokka manuscript · refs.bib'},
];
const searchRefused = (kind: string) => (cause: unknown) => {assert.ok(cause instanceof ContextSessionError, String(cause)); assert.equal(cause.kind, kind); assert.equal(cause.toWire(), kind.slice(0, 1).toLowerCase() + kind.slice(1)); return true;};

test("the resource search keeps Core's own rows: three kinds in one order, sixty of a kind, and the bound of the query", async t => {
  const f = await fixtureWithObjects(t);
  await searchedRows(f.store);
  // Kinds in the order papers, notes, files; the query's case is not its own; rows their state keeps out are absent.
  assert.deepEqual(await searchResources(f.store, 'quokka'), SEARCHED);
  assert.deepEqual(await searchResources(f.store, 'QUOKKA'), SEARCHED);
  // An empty query names every row, sixty of a kind.
  const many = await searchResources(f.store, 'platypus');
  assert.deepEqual(many.map(row => row.resource.kind), Array.from({length: 60}, () => 'paper'));
  assert.deepEqual(many.map(row => row.resource.resourceId), Array.from({length: 60}, (_unused, index) => `item-many-${String(index).padStart(2, '0')}`));
  // The query is bounded in bytes, before anything is read.
  await assert.rejects(searchResources(f.store, 'x'.repeat(513)), searchRefused('InvalidInput'));
  assert.deepEqual(await searchResources(f.store, 'x'.repeat(512)), []);
  // A read that fails is the search's own storage failure.
  const failing = {all: async () => {throw new Error('disk');}} as unknown as Connection;
  await assert.rejects(contextSources.search(failing, 'quokka'), searchRefused('Unavailable'));
});

test("the resource search asks the packages for the kinds they declare a search for, before the connection; the other kinds read as Core always read them", async t => {
  const f = await fixtureWithObjects(t);
  await searchedRows(f.store);
  const log: string[] = [];
  const served = (kind: string): contextSources.Resource => kind === 'paper' ? {kind: 'paper', resourceId: 'served-item', attachmentId: 'served-att', pageIndex: null}
    : {kind: 'manuscriptFile', resourceId: uuidOf('b'), path: 'served.tex'};
  const {providers, conflicts} = ContextSourceProviders.new([
    {pluginId: 'synthetic-shelves', packageKey: 'a'.repeat(64), contextSources: [{kind: 'paper', search: 'search_shelves', searchCapability: 'shelves.search'}]},
    {pluginId: 'synthetic-drafts', packageKey: 'b'.repeat(64), contextSources: [{kind: 'manuscriptFile', operation: 'read_context_source', capability: 'drafts.files', search: 'search_drafts', searchCapability: 'drafts.search'}]}],
    async read => {
      log.push(`ask ${read.provider.pluginId} ${read.provider.operation} ${read.provider.capability} ${JSON.stringify(read.question)}`);
      const query = (read.question as {query: string}).query;
      if (query === 'fails') throw new PluginDeclaredError('unavailable', 'The shelves are closed.', {});
      if (query === 'crashed') throw new PluginDataError('plugin_backend_exited', 'The backend is gone.', 'notStarted');
      if (query === 'QUOKKA') return {candidates: []};
      if (query === 'misshapen') return {shelves: []};
      if (query === 'otherkind') return {candidates: [{resource: {kind: 'note', resourceId: uuidOf('a')}, label: 'A note from a package'}]};
      return {candidates: Array.from({length: query === 'many' ? 70 : 1}, (_unused, index) => ({resource: served(read.provider.kind), label: `${read.provider.pluginId} ${index}`}))};
    });
  assert.deepEqual(conflicts, []);
  const store = f.store.withContextSourceProviders(providers!), connect = store.connection.bind(store);
  store.connection = async () => {log.push('connect'); return connect();};
  // Papers, the notes Core reads, files: an asked kind carries the package's candidates and labels, in the order Core kept.
  const merged = await searchResources(store, 'quokka');
  assert.deepEqual(merged.map(row => [row.resource.kind, row.label]), [['paper', 'synthetic-shelves 0'], ['note', '笔记 · Quokka notes'], ['manuscriptFile', 'synthetic-drafts 0']]);
  assert.deepEqual(merged.map(row => row.resource), [served('paper'), SEARCHED[3]!.resource, served('manuscriptFile')]);
  // Each ask is one question naming its kind, under the operation declared for the search — not the kind's content read — and before the connection.
  assert.deepEqual(log.splice(0), ['ask synthetic-shelves search_shelves shelves.search {"question":"search","kind":"paper","query":"quokka"}',
    'ask synthetic-drafts search_drafts drafts.search {"question":"search","kind":"manuscriptFile","query":"quokka"}', 'connect']);
  // An empty answer is the package's: Core's own rows of that kind are not read behind it.
  assert.deepEqual((await searchResources(store, 'QUOKKA')).map(row => row.label), ['笔记 · Quokka notes']);
  // A failed ask — the package's refusal or the machinery's — and an answer that is not the kind's candidates are the search's storage failure.
  for (const query of ['fails', 'crashed', 'misshapen', 'otherkind']) await assert.rejects(searchResources(store, query), searchRefused('Unavailable'));
  // Core keeps the ceiling of a kind: the first sixty of a longer answer.
  const many = await searchResources(store, 'many');
  assert.deepEqual([many.length, many[0]?.label, many[59]?.label, many[60]?.label, many[119]?.label], [120, 'synthetic-shelves 0', 'synthetic-shelves 59', 'synthetic-drafts 0', 'synthetic-drafts 59']);
  // The bound of the query is checked before anything is asked.
  const asked = log.length;
  await assert.rejects(searchResources(store, 'x'.repeat(513)), searchRefused('InvalidInput'));
  assert.equal(log.length, asked);
  // A provider that declares no search for the kind leaves it to Core's rows, content read or not.
  const contentOnly = ContextSourceProviders.new([{pluginId: 'synthetic', packageKey: 'c'.repeat(64), contextSources: [{kind: 'paper', operation: 'read_shelf', capability: 'shelves.read'}]}],
    async () => assert.fail('no question is asked here')).providers;
  assert.deepEqual(await searchResources(f.store.withContextSourceProviders(contentOnly!), 'quokka'), SEARCHED);
  assert.deepEqual(await searchResources(f.store, 'quokka'), SEARCHED);
});
