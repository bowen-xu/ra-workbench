import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {fixture, start, writePackage, sdk} from './plugin-data-fixture.mts';
import {PluginParticipantRegistry, ParticipantError} from '../../src/plugin-data/participants/index.mts';
import {attachPluginData, type RuntimePluginPlatform} from '../../src/app/runtime-plugins.mts';
import {sources} from '../../src/app/core-sources.mts';
import {createConversation} from '../../src/agent/repository/journal.mts';
import {ConversationId} from '@research-assistant/agent-core/conversation';
import {SqliteConversationCatalog} from '../../src/agent/repository/catalog.mts';
import {AgentSessionService} from '../../src/agent/service.mts';
import {setDirectory} from '../../src/agent/context-session/workspace.mts';

export async function directoryFixture(t: TestContext, mode = 'normal') {
  const f = await fixture(t), target = randomUUID(), conversation = randomUUID(), participants = new PluginParticipantRegistry();
  const observations: {bindings: string[]; fence: boolean}[] = [];
  let pause: (() => Promise<void>) | undefined;
  let policyFailure = false;
  participants.register('core.directory-probe', {observe: {access: 'read', async handle(context) {
    const rows = await context.db.all('select resource_id from agent_conversation_bindings where conversation_id=?1', [conversation]);
    observations.push({bindings: rows.map(row => String(row.resource_id)), fence: context.fence !== undefined});
    await pause?.();
    if (mode === 'participant-fail' && observations.length === 2) throw new ParticipantError('synthetic_participant_refused', 'synthetic refusal', {marker: 'retained'});
    if (mode === 'policy-fail' && observations.length === 2) {
      const original = context.db.pluginPolicy!.bind(context.db);
      context.db.pluginPolicy = async value => {await original(value); if (value === null && !policyFailure) {policyFailure = true; throw new Error('synthetic policy restoration failure');}};
    }
    if ((mode === 'commit-unknown' || mode === 'rollback-fail') && observations.length === 2) {
      const original = context.db.exec.bind(context.db);
      context.db.exec = async sql => {
        if (mode === 'rollback-fail' && sql.toLowerCase() === 'rollback') throw new Error('synthetic rollback not confirmed');
        await original(sql);
        if (mode === 'commit-unknown' && sql.toLowerCase() === 'commit') throw new Error('synthetic lost commit observation');
      };
      if (mode === 'rollback-fail') throw new ParticipantError('synthetic_force_rollback', 'synthetic refusal');
    }
    return {observations: observations.length};
  }}});
  await writePackage(join(f.packages, 'sample-directories'), 'sample-directories', [
    'create table sample_directories__items(id text primary key,label text not null);',
  ], {capability: 'sample.directories', participants: ['core.directory-probe'], operations: [['list_directories', 'read']],
    agent: {contextSources: [{kind: 'noteGroup', directory: 'list_directories'}]},
    statements: {item: ['read', 'select label from sample_directories__items where id=?1', [['text', false]], [['text', false]]]},
    backend: `#!/usr/bin/env node
import {serveBackend,BackendFailure,encodeFrame} from ${JSON.stringify(sdk)};
const calls=new Map();
await serveBackend({async list_directories({payload,read,callParticipant}) {
 const id=payload.request.id,n=(calls.get(id)||0)+1;calls.set(id,n);
 await callParticipant('core.directory-probe','observe',{});
 if(n===2&&${JSON.stringify(mode)}==='fail')throw new BackendFailure('synthetic_directory_refused','synthetic refusal',{marker:'second'});
 if(n===2&&${JSON.stringify(mode)}==='crash')process.exit(3);
 if(n===2&&${JSON.stringify(mode)}==='protocol')process.stdout.write(encodeFrame({type:'ready',protocolVersion:1}));
 if(n===2&&${JSON.stringify(mode)}==='missing')return {directories:[]};
 const row=(await read('item',[{kind:'text',value:id}]))[0];
 return {directories:row?[{id,title:n===2&&${JSON.stringify(mode)}==='rename'?'Final title':row[0].value}]:[]};
}}, {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`});
  if (mode === 'rival') await writePackage(join(f.packages, 'a-rival'), 'a-rival', [], {
    capability: 'sample.directories', operations: [['list_directories', 'read']], statements: {},
    backend: `#!/usr/bin/env node
import {serveBackend} from ${JSON.stringify(sdk)};
await serveBackend({async list_directories(){return {directories:[{id:${JSON.stringify(target)},title:'Wrong provider'}]};}},
 {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`});
  const app = await start(t, f, 2_000, {participants, backendEnvironment: async () => {
    // The environment callback receives paths only (lock level L2); it can
    // never borrow SQL, so it may run before or around scope SQL alike.
    await new Promise(resolve => setImmediate(resolve));
    return {};
  }});
  const owner = await app.store.connection();
  try {
    await createConversation(owner.raw, ConversationId.fromUuid(conversation), 'Synthetic directory');
    await owner.raw.run('insert into sample_directories__items(id,label) values(?1,?2)', [target, 'Initial title']);
  } finally {await owner.close();}
  const platform: RuntimePluginPlatform = {protocol: {handle() {}}, resourceDirectory: async () => f.packages,
    appDataDirectory: async () => f.data, resolveAsset: async () => null, configuredHeaders: undefined, report: message => assert.fail(message)};
  const attached = await attachPluginData({catalog: app.catalog, pluginData: app.service, platform}, sources());
  assert.ok(attached.contextSourceProviders);
  const store = app.store.withContextSourceProviders(attached.contextSourceProviders), catalog = SqliteConversationCatalog.fromAppStore(store);
  const sessions = await AgentSessionService.fromAppStore(store);
  f.closers.push(() => sessions.shutdown());
  const set = (expectedDirectoryId: string | null, directoryId: string | null) => setDirectory(store, catalog, sessions, {conversationId: conversation, expectedDirectoryId, directoryId});
  const bindings = () => app.store.query(async db => (await db.all('select resource_id from agent_conversation_bindings where conversation_id=?1', [conversation])).map(row => String(row.resource_id)));
  const key = app.packages.find(item => (item.manifest as {id: string}).id === 'sample-directories')!.packageKey;
  return {...app, f, target, conversation, store, sessions, observations, set, bindings, key, pause: (action: () => Promise<void>) => {pause = action;}};
}

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => {resolve = done;});
  return {promise, resolve};
}
