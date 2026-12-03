import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {execFileSync, spawn} from 'node:child_process';
import path from 'node:path';
import {startElectronDevelopment, type DevelopmentEvent} from '../scripts/electron-development.mts';
import {resolveRuntimePlugin} from './resolve-runtime-plugin.mts';

const root = path.resolve(import.meta.dirname, '..');
const literature = await resolveRuntimePlugin('source');
const literatureRoot = literature.root;
const latest = JSON.parse(await readFile(path.join(literatureRoot, 'artifacts/plugin/latest.json'), 'utf8')) as {package: string};
const composition = await mkdtemp(path.join(root, '.tmp/native-chrome-smoke-'));
const profile = await mkdtemp(path.join(composition, 'profile-'));
const plugins = path.join(profile, 'plugins'); await mkdir(plugins, {recursive: true});
await cp(path.join(literatureRoot, 'artifacts/plugin', latest.package), path.join(plugins, literature.packageId), {recursive: true});
await writeFile(path.join(profile, 'core-initialization.json'), JSON.stringify({
  identifier: 'com.bowenxu.research-assistant.dev', version: '0.8.0', isDebugBuild: false, usesDevelopmentData: true,
  paths: {data: path.join(profile, 'data'), configuration: path.join(profile, 'configuration'), cache: path.join(profile, 'cache'), home: path.join(profile, 'home'), resources: root, development: profile},
}));
execFileSync(process.execPath, ['scripts/build-core-runtime.mts'], {cwd: root, stdio: 'inherit'});
const freePort = async (): Promise<number> => {
  const server = createServer(); await new Promise<void>((resolve, reject) => {server.once('error', reject); server.listen(0, '127.0.0.1', resolve);});
  const address = server.address(); if (address === null || typeof address === 'string') throw new Error('NATIVE_CHROME_PORT_MISSING');
  const port = address.port; await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); return port;
};
const events: DevelopmentEvent[] = [];
const owner = await startElectronDevelopment({root, profile, port: await freePort(), verify: true, onEvent: event => events.push(event)});
try {
  const deadline = performance.now() + 90_000;
  while (!events.some(event => event.kind === 'ready') && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  if (!events.some(event => event.kind === 'ready')) throw new Error('NATIVE_CHROME_ELECTRON_READY_TIMEOUT');
  await owner.verify('status');
  console.log('chain', JSON.stringify(await owner.verify('literature-runtime-chain')));
  let catalogReady = false;
  for (let attempt = 0; attempt < 360 && !catalogReady; attempt++) {
    try {await owner.verify('catalog-check'); catalogReady = true;}
    catch (cause) {if (!String(cause).includes('plugin_host_busy') || attempt === 359) throw cause; await new Promise(resolve => setTimeout(resolve, 250));}
  }
  const connectorRoot = path.join(literatureRoot, 'connector');
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const response = await fetch('http://127.0.0.1:23121/connector/ping', {headers: {
        'Content-Type': 'application/json',
        'X-Zotero-Connector-API-Version': '3',
        'X-Research-Assistant-Connector-API-Version': '2',
      }, signal: AbortSignal.timeout(500)});
      if (response.ok && response.headers.get('x-research-assistant-version')) break;
    } catch {}
    if (attempt === 39) throw new Error('NATIVE_CHROME_CONNECTOR_READY_TIMEOUT');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const child = spawn(process.execPath, ['--experimental-strip-types', 'scripts/smoke.mts'], {
    cwd: connectorRoot,
    env: {...process.env, NODE_PATH: path.join(root, 'node_modules'), RA_CONNECTOR_NATIVE_ENDPOINT: 'http://127.0.0.1:23121/'},
    stdio: 'inherit',
  });
  const code = await new Promise<number>((resolve, reject) => {child.once('error', reject); child.once('exit', value => resolve(value ?? 1));});
  if (code !== 0) throw new Error(`NATIVE_CHROME_SMOKE_FAILED:${code}`);
  console.log(JSON.stringify({status: 'passed', endpoint: 'http://127.0.0.1:23121/', literaturePackageSeeded: true, events: events.filter(event => event.kind === 'ready').length}));
} finally {await owner.close().catch(() => undefined); await rm(composition, {recursive: true, force: true});}
