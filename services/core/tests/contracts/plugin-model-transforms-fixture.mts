/** Real SDK protocol children for the pure-host boundary; no word result is faked. */
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fixture, sdk, writePackage, type Fixture} from './plugin-data-fixture.mts';
import type {TestContext} from 'node:test';

export const capability = 'sample.model-transforms';
export const required = {id: 'core.plugin-model-transforms', version: 1, provider: 'core'};
export function backend(observation: string): string {
  return `#!/usr/bin/env node
import {appendFile} from 'node:fs/promises';
import {serveBackend} from ${JSON.stringify(sdk)};
async function prepare({payload,read,write,callParticipant}) {
  await appendFile(${JSON.stringify(observation)}, JSON.stringify(payload)+'\\n');
  if(payload.mode==='read') return read('undeclared');
  if(payload.mode==='write') return write('undeclared');
  if(payload.mode==='participant') return callParticipant('core.agent-sessions','readConversation',{});
  if(payload.mode==='stall') return new Promise(()=>{});
  return {value:'pure',echo:payload};
}
await serveBackend({prepare, async parse({payload}) {return {echo:payload};}},
  {input:process.stdin,write:bytes=>process.stdout.write(bytes)});
`;
}
export async function purePackage(f: Fixture, text = backend(join(f.root, 'phase-observations.jsonl'))) {
  const directory = join(f.packages, 'pure');
  await writePackage(directory, 'sample-pure', [], {capability, backend: text, statements: {},
    operations: [['prepare', 'read'], ['parse', 'read']], participants: ['core.agent-sessions']});
  const path = join(directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8')) as {
    consumes: {required: unknown[]}; data: {modelTransforms?: unknown[]}; agent?: unknown;
  };
  manifest.consumes.required.push(required);
  manifest.data.modelTransforms = [{name: 'sample_pure', capability, prepare: 'prepare', parse: 'parse'}];
  await writeFile(path, JSON.stringify(manifest));
  return {directory, path, manifest};
}
export async function pureFixture(t: TestContext) {
  const f = await fixture(t), package_ = await purePackage(f);
  return {...f, ...package_, observation: join(f.root, 'phase-observations.jsonl')};
}
export async function observations(path: string): Promise<unknown[]> {
  try {return (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(value => JSON.parse(value));}
  catch (cause) {if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return []; throw cause;}
}
