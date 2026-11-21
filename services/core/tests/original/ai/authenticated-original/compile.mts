/** Complete original compile acceptance and nested SyncTeX result verification. */
import {mkdir, writeFile, readFile, realpath} from 'node:fs/promises';
import {join, dirname, relative, isAbsolute} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {LatexToolchainInfoSerde} from '@research-assistant/workbench-backend-sdk/writing-compile';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {NativePreviewService} from '../../../../src/runtime-plugins/native/index.mts';
import {Binding} from '../../../../src/runtime-plugins/writing-projects/context.mts';
import {AgentCompileSource} from '../../../../src/runtime-plugins/writing-projects/compile/workspace.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {AppStore} from '../../../../src/storage/app-store.mts';
import {AgentSessionService} from '../../../../src/agent/service.mts';
import {AgentModelResolver} from '../../../../src/agent/model.mts';
import {AgentChatGptAuthentication} from '../../../../src/agent/authentication/index.mts';
import {WritingSubmissionService} from '../../../../src/agent/writing-submission.mts';
import {executionProfile} from '../../../../src/agent/execution-profile.mts';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import type {CodexAppServerManager} from '../../../../src/ai/codex-app-server.mts';
import {json, object} from '../provider-original/fixture.mts';
import {check, step, seedWritingManuscript, sha256Hex, writingSelection} from './agent-fixture.mts';
export async function runRealCompileAgent(bridge: CodexAppServerManager, work: string): Promise<void> {
  const repository = testRepositoryRoot(), packages = process.env.RESEARCH_ASSISTANT_TEST_WRITING_V2_PACKAGES; check(packages, 'Setup');
  const directory = await step('Setup', realpath(packages)), inside = relative(join(repository, '.tmp'), directory); check(!isAbsolute(inside) && inside !== '..' && !inside.startsWith('../'), 'Setup');
  const catalog = new RuntimePluginCatalog(directory), listing = await step('Setup', catalog.discover()); check(listing.packages.length === 1, 'Setup'); const package_ = listing.packages[0]; check(package_, 'Setup');
  const service = new NativePreviewService(catalog), binding = new Binding(service, catalog, package_.packageKey); let failure: unknown;
  try {await runRealCompileAgentWithBinding(bridge, work, binding);} catch (error) {failure = error;}
  try {await step('Setup', service.shutdown());} catch (error) {failure ??= error;} if (failure !== undefined) throw failure;
}
async function runRealCompileAgentWithBinding(bridge: CodexAppServerManager, work: string, binding: Binding): Promise<void> {
  const db = await step('Setup', sqlite3.open(':memory:')); await step('Setup', migrate(db));
  let store = (await AppStore.forTest(db, join(work, 'objects'))).withoutStaticWritingContextSources().withoutStaticWritingCompileSources();
  if (process.platform !== 'win32') store = store.withoutStaticWritingWorkspaceSource(); store = store.withNativeWritingContext(binding);
  const service = await step('Setup', AgentSessionService.fromAppStore(store)), [conversationId, manuscriptId, , sourceHash] = await seedWritingManuscript(store);
  const nestedSource = join(store.manuscriptDirectory(), manuscriptId, 'source/sections/introduction.tex'); await step('Setup', mkdir(dirname(nestedSource), {recursive: true}));
  const nestedBytes = Buffer.from('\\section{Agent nested source.}\\n'); await step('Setup', writeFile(nestedSource, nestedBytes)); const nestedHash = sha256Hex(nestedBytes);
  {await using guard = await store.connection(); await step('Setup', guard.raw.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,'sections/introduction.tex','tex',?2,?3,'now')", [manuscriptId, BigInt(nestedBytes.length), nestedHash]));}
  const models = AgentModelResolver.fromAppStore(store, JsonCredentialStore.fromPath(join(work, 'credentials.json'))).withChatgpt(new AgentChatGptAuthentication(bridge));
  const writing = WritingSubmissionService.fromAppStore(store).withModelResolver(models), sourcePath = join(store.manuscriptDirectory(), manuscriptId, 'source/main.tex'), original = await step('Setup', readFile(sourcePath));
  const record = await step('Setup', writing.prepare(models, {resources: [], userInput: [], conversationId, requestId: randomUUID(), text: 'Call research_compile_workspace exactly once with rootPath `main.tex` and engine `pdflatex`. After the tool returns, reply with only COMPILE_READY.',
    context: {manuscriptId, files: [{relativePath: 'main.tex', expectedDiskSha256: sourceHash, buffer: null, selection: null}]}, retrieval: null, sessionConfig: null, turnConfig: null, model: writingSelection}));
  const receipt = {conversation_id: conversationId, request_id: record.record.request_id, manuscript_id: manuscriptId}, prepared = await step('Admission', writing.prepareWorkspace(receipt, record.record.context_snapshot_id, {manuscriptId, buffers: []}));
  const approved = await step('Admission', writing.approveWorkspace(prepared)), approvedRoot = await approved.lease.workingDirectory();
  await step('Setup', mkdir(join(approvedRoot, 'sections'), {recursive: true})); await step('Setup', writeFile(join(approvedRoot, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n\\input{sections/introduction}\n\\end{document}\n'));
  await step('Setup', writeFile(join(approvedRoot, 'sections/introduction.tex'), '\\section{Agent nested source.}\n')); await approved.lease[Symbol.asyncDispose]();
  const model = record.record.input.model, requestId = record.record.request_id, turnId = record.record.turn_id, snapshot = record.record.context_snapshot_id;
  const admission = await step('Admission', writing.startConfirmed(service, record, {receipt, contextSnapshotId: snapshot, model}, executionProfile(model, 'chatGptDefault')));
  check(admission.kind === 'Started', 'Admission'); check(await admission.owned.task.wait() === 'Completed', 'Task');
  const turn = (await step('Projection', service.open(ConversationId.fromUuid(conversationId)))).turn(turnId); check(turn?.outcome === 'completed', 'Projection'); const items = [...turn.items.values()];
  check(items.some(item => item.kind.type === 'toolCall' && item.kind.name === 'research_compile_workspace'), 'MissingCompileCall');
  let result: ReturnType<typeof object> | null = null;
  for (const item of items) if (item.kind.type === 'toolResult' && item.kind.isError === false) {try {
    const value = object(decodeJsonValue(Buffer.from(item.text))), identity = object(value.identity), artifacts = object(value.artifacts);
    if (value.status === 'succeeded' && value.resultId === value.compileVersion && identity.conversationId === conversationId && identity.requestId === requestId && identity.turnId === turnId && identity.contextSnapshotId === snapshot && artifacts.pdf !== undefined && artifacts.pdf !== null && artifacts.synctex !== undefined && artifacts.synctex !== null) {result = value; break;}
  } catch {}}
  check(result && typeof result.resultId === 'string', 'CompileResult'); const resultDirectory = join(store.writingCacheDirectory(), 'agent-compile-results', result.resultId);
  await step('CompileResult', store.blocking(async compileStore => {
    await using synctex = await AgentCompileSource.new(binding); const toolchainJson = Buffer.from(LatexToolchainInfoSerde.encode(await synctex.detect(compileStore))).toString();
    const query = {toolchainJson, runtimeHome: join(compileStore.writingCacheDirectory(), 'toolchain-home'), snapshot: join(resultDirectory, 'source'), outputDirectory: resultDirectory, pdf: join(resultDirectory, 'result.pdf')};
    const forward = await synctex.forward(query, 'sections/introduction.tex', 1, 0), match = forward[0]; check(match, 'CompileResult');
    const inverse = await synctex.inverse(query, match.page, match.x + match.width / 2, match.y + match.height / 2); check(inverse.some(location => location.relativePath === 'sections/introduction.tex'), 'CompileResult');
  }));
  check(items.some(item => item.kind.type === 'assistantMessage' && item.text.includes('COMPILE_READY')), 'MissingAnswer'); check((await step('Setup', readFile(sourcePath))).equals(original), 'Application');
}
