import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from './electron-development.mts';

const root = path.resolve(import.meta.dirname, '..');
const writingRoot = path.resolve(root, '../plugins/ra-writing-projects');
const latest = JSON.parse(await readFile(path.join(writingRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
const composition = await mkdtemp(path.join(root, '.tmp/native-writing-agent-'));
const profile = await mkdtemp(path.join(composition, 'profile-'));
const fixtureRoot = await mkdtemp('/private/tmp/research-assistant-writing-diff-agent-');
const plugins = path.join(profile, 'plugins');
await mkdir(plugins, {recursive: true});
await cp(path.join(writingRoot, 'artifacts/plugin', latest.package), path.join(plugins, 'writing_projects'), {recursive: true});
await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify({
  identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: true,
  paths: {data: path.join(profile, 'data'), configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'), home: path.join(profile, 'home'), resources: root, development: profile},
}));

const freePort = async (): Promise<number> => {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('NATIVE_WRITING_AGENT_PORT_MISSING');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
};

const previous = {
  enabled: process.env.RESEARCH_ASSISTANT_NATIVE_WRITING_ACCEPTANCE,
  fixture: process.env.RESEARCH_ASSISTANT_NATIVE_WRITING_ACCEPTANCE_ROOT,
  profile: process.env.RESEARCH_ASSISTANT_DESKTOP_CORE_PROFILE,
};
process.env.RESEARCH_ASSISTANT_NATIVE_WRITING_ACCEPTANCE = '1';
process.env.RESEARCH_ASSISTANT_NATIVE_WRITING_ACCEPTANCE_ROOT = fixtureRoot;
process.env.RESEARCH_ASSISTANT_DESKTOP_CORE_PROFILE = 'development';
const events: DevelopmentEvent[] = [];
let owner: Awaited<ReturnType<typeof startElectronDevelopment>> | undefined;
let packageKey = '';
let manuscriptId = '';
  let cancellationManuscriptId = '';
try {
  owner = await startElectronDevelopment({root, profile, port: await freePort(), verify: true, onEvent: event => events.push(event)});
  const deadline = performance.now() + 120_000;
  while (!events.some(event => event.kind === 'ready') && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!events.some(event => event.kind === 'ready')) throw new Error('NATIVE_WRITING_AGENT_ELECTRON_READY_TIMEOUT');
  await owner.verify('status');
  const fixture = await owner.verify('writing-agent-fixture-create') as {packageKey: string; manuscriptId: string; sha256: string; content: string};
  packageKey = fixture.packageKey; manuscriptId = fixture.manuscriptId;
  const requiredInput = 'Apply the approved synthetic writing patch.';
  await writeFile(path.join(fixtureRoot, 'native-acceptance.json'), JSON.stringify({dataDirectory: fixtureRoot, manuscriptId}));
  await writeFile(path.join(fixtureRoot, 'native-acceptance-model.json'), JSON.stringify({schemaVersion: 1, manuscriptId, requiredInput, pauseBeforeCall: null,
    steps: [{kind: 'tool', name: 'research_apply_patch', arguments: {patch: `*** Begin Patch\n*** Update File: workspace/${manuscriptId}/main.tex\n@@\n-Synthetic Electron Agent fixture.\n+Synthetic Electron Agent fixture changed.\n*** End Patch`}}, {kind: 'text', text: 'Synthetic workspace patch completed.'},
      {kind: 'text', text: 'Synthetic final answer after delivery.'}, {kind: 'text', text: 'Synthetic final answer continuation.'}, {kind: 'text', text: 'Synthetic final answer complete.'}]}));
  const result = await owner.verify('writing-agent-tool', undefined, {manuscriptId, expectedSha256: fixture.sha256, delivery: true}) as Record<string, unknown>;
  if (result.toolCall !== true || result.toolResult !== true || result.terminal !== true || result.durable !== true || result.delivery !== true) throw new Error('NATIVE_WRITING_AGENT_ACCEPTANCE_INCOMPLETE');
  const deliveryConversationId = String(result.conversationId);
  await owner.close(); owner = undefined;
  await new Promise(resolve => setTimeout(resolve, 500));
  const reopenedEvents: DevelopmentEvent[] = [];
  owner = await startElectronDevelopment({root, profile, port: await freePort(), verify: true, onEvent: event => reopenedEvents.push(event)});
  const reopenedDeadline = performance.now() + 120_000;
  while (!reopenedEvents.some(event => event.kind === 'ready') && performance.now() < reopenedDeadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!reopenedEvents.some(event => event.kind === 'ready')) throw new Error('NATIVE_WRITING_AGENT_REOPEN_READY_TIMEOUT');
  const deliveryReopen = await owner.verify('writing-agent-delivery-reopen', undefined, {conversationId: deliveryConversationId, manuscriptId}) as Record<string, unknown>;
  if (deliveryReopen.historyDurable !== true || deliveryReopen.deliverySettled !== true) throw new Error('NATIVE_WRITING_AGENT_DELIVERY_REOPEN_INCOMPLETE');
  const cancellationFixture = await owner.verify('writing-agent-fixture-create') as {manuscriptId: string; sha256: string};
  cancellationManuscriptId = cancellationFixture.manuscriptId;
  await writeFile(path.join(fixtureRoot, 'native-acceptance.json'), JSON.stringify({dataDirectory: fixtureRoot, manuscriptId: cancellationFixture.manuscriptId}));
  await writeFile(path.join(fixtureRoot, 'native-acceptance-model.json'), JSON.stringify({schemaVersion: 1, manuscriptId: cancellationFixture.manuscriptId, requiredInput, pauseBeforeCall: null,
    steps: [{kind: 'tool', name: 'research_apply_patch', arguments: {patch: `*** Begin Patch\n*** Update File: workspace/${cancellationFixture.manuscriptId}/main.tex\n@@\n-Synthetic Electron Agent fixture.\n+Synthetic canceled workspace patch.\n*** End Patch`}}, {kind: 'text', text: 'Synthetic canceled workspace patch.'}]}));
  const cancelled = await owner.verify('writing-agent-cancel-recovery', undefined, {manuscriptId: cancellationFixture.manuscriptId, expectedSha256: cancellationFixture.sha256}) as Record<string, unknown>;
  if (cancelled.cancelled !== true || cancelled.terminal !== true || cancelled.durable !== true || cancelled.restored !== true) throw new Error('NATIVE_WRITING_AGENT_CANCEL_RECOVERY_INCOMPLETE');
  console.log(JSON.stringify({status: 'passed', packageKey, manuscriptId, fixtureRoot, events: events.filter(event => event.kind === 'ready').length + reopenedEvents.filter(event => event.kind === 'ready').length, deliveryColdReopen: true, ...result, ...cancelled}));
} finally {
  if (owner !== undefined) {
    if (packageKey !== '' && manuscriptId !== '') await owner.verify('writing-agent-fixture-cleanup', undefined, {packageKey, manuscriptId}).catch(() => undefined);
    if (packageKey !== '' && cancellationManuscriptId !== '') await owner.verify('writing-agent-fixture-cleanup', undefined, {packageKey, manuscriptId: cancellationManuscriptId}).catch(() => undefined);
    await owner.close().catch(() => undefined);
  }
  await rm(fixtureRoot, {recursive: true, force: true});
  await rm(composition, {recursive: true, force: true});
  for (const [key, value] of Object.entries(previous)) {
    const name = key === 'enabled' ? 'RESEARCH_ASSISTANT_NATIVE_WRITING_ACCEPTANCE' : key === 'fixture' ? 'RESEARCH_ASSISTANT_NATIVE_WRITING_ACCEPTANCE_ROOT' : 'RESEARCH_ASSISTANT_DESKTOP_CORE_PROFILE';
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}
