/** A plugin-owned synthetic scenario against the Core command boundary. The
 * entire program (including its child and loopback peer) runs outside the sandbox. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {decodeJsonValue, encodeJsonValue, isJsonObject, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {CommandContext} from '../../src/app/command-context.mts';
import {dispatchCoreCommand} from '../../src/app/command-dispatch.mts';
import {dispatchPluginOperation} from '../../src/runtime-plugins/host-operations/index.mts';
import {start, type Fixture} from '../contracts/plugin-data-fixture.mts';

type Scenario = {schemaVersion: 1; capability: string; name: string; requestId: string; input: Readonly<Record<string, JsonValue>>; httpPath: string;
  probe?: {capability:string;operation:string;requestId?:string;payload:Readonly<Record<string,JsonValue>>}};
const scenarioPath = process.env.RA_PLUGIN_BACKGROUND_CRASH_SCENARIO, builtPackage = process.env.RA_PLUGIN_PACKAGE;
if (!scenarioPath || !path.isAbsolute(scenarioPath) || !builtPackage || !path.isAbsolute(builtPackage)) throw new Error('Absolute plugin package and crash scenario paths are required');
const scenario = JSON.parse(await readFile(scenarioPath, 'utf8')) as Scenario;
if (scenario.schemaVersion !== 1 || !isJsonObject(scenario.input) || ![scenario.capability,scenario.name,scenario.requestId].every(value => typeof value === 'string' && value.length > 0 && value.length <= 128)
  || typeof scenario.httpPath !== 'string' || !scenario.httpPath.startsWith('/') || scenario.httpPath.includes('..') || /[?#\u0000-\u001f\u007f]/u.test(scenario.httpPath))
  throw new Error('Invalid background crash scenario');
function expand(value: JsonValue, base: string): JsonValue {
  if (value === '$HTTP') return base;
  if (typeof value === 'string' && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || /^[A-Za-z]:/u.test(value)
    || /^~(?:[\\/]|$)/u.test(value) || value.split(/[\\/]/u).includes('..') || value.includes('\0'))) throw new Error('Scenario paths must use a temporary placeholder');
  if (Array.isArray(value)) return value.map(item => expand(item,base));
  if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([key,item]) => [key,expand(item,base)]));
  return value;
}
function data(root: string): Fixture {return {root,packages:path.join(root,'packages'),data:path.join(root,'data'),closers:[]};}
const t = {after() {}} as Parameters<typeof start>[0];
async function command(service: Awaited<ReturnType<typeof start>>['service'], mode: 'open' | 'start' | 'wait', payload: JsonValue): Promise<JsonValue> {
  const context = {application:{state: () => service}} as unknown as CommandContext;
  const reply = await dispatchCoreCommand(context,'synthetic',`${mode}_plugin_background_work`,encodeJsonValue(payload));
  if (!reply.ok) {
    if (reply.error.kind === 'declared') throw Object.assign(new Error('background work rejected'),decodeJsonValue(reply.error.bytes));
    throw new Error(`Unexpected Core failure: ${reply.error.kind}`);
  }
  assert.equal(reply.result.kind,'json'); return decodeJsonValue(reply.result.bytes);
}

if (process.env.RA_BACKGROUND_CRASH_CHILD === '1') {
  const root = process.env.RA_BACKGROUND_CRASH_ROOT, base = process.env.RA_BACKGROUND_CRASH_HTTP;
  if (!root || !base || !process.send) throw new Error('Crash child context missing');
  const app = await start(t,data(root));
  const key = app.packages[0]!.packageKey;
  const instanceId = randomUUID();
  await command(app.service,'open',{packageKey:key,instanceId});
  const ticket = await command(app.service,'start',{packageKey:key,instanceId,capability:scenario.capability,name:scenario.name,requestId:scenario.requestId,input:expand(scenario.input,base)});
  assert.ok(isJsonObject(ticket) && typeof ticket.workId === 'string');
  if (scenario.probe !== undefined) {
    const probe = scenario.probe;
    if (typeof probe.capability !== 'string' || typeof probe.operation !== 'string' || !isJsonObject(probe.payload)) throw new Error('Invalid concurrent probe');
    const context = {application:{tryState: (name:string) => name === 'PluginDataService' ? app.service : null,
      state: (name:string) => name === 'RuntimePluginCatalog' ? app.catalog : app.store}} as unknown as CommandContext;
    const reply = await dispatchPluginOperation(context,'probe',encodeJsonValue({packageKey:key,capability:probe.capability,operation:probe.operation,
      payload:expand(probe.payload,base),...(probe.requestId === undefined ? {} : {requestId:probe.requestId})}));
    assert.ok(reply.ok,'same-package operation must finish while HTTP is still unanswered');
  }
  process.send({workId:ticket.workId});
  await new Promise<void>(() => {});
} else {
  const root = await mkdtemp(path.join(tmpdir(),'ra-plugin-background-crash-')), f = data(root);
  let requests = 0, unexpected = false;
  const arrived = Promise.withResolvers<void>();
  const server = createServer((request, _response) => {
    requests++; if (request.method !== 'GET' || request.url !== scenario.httpPath) unexpected = true; arrived.resolve();
    // Leave the request unanswered until the process is killed.
  });
  let child: ReturnType<typeof spawn> | undefined, app: Awaited<ReturnType<typeof start>> | undefined;
  try {
    await cp(builtPackage,path.join(f.packages,'package'),{recursive:true});
    await new Promise<void>((resolve,reject) => {server.once('error',reject); server.listen(0,'127.0.0.1',resolve);});
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}`;
    child = spawn(process.execPath,[fileURLToPath(import.meta.url)],{env:{...process.env,RA_BACKGROUND_CRASH_CHILD:'1',RA_BACKGROUND_CRASH_ROOT:root,RA_BACKGROUND_CRASH_HTTP:base},stdio:['ignore','inherit','inherit','ipc']});
    const timeout = new Promise<never>((_,reject) => {const timer = setTimeout(() => reject(new Error('Crash setup timed out')),30_000); timer.unref();});
    const [message] = await Promise.race([Promise.all([once(child,'message'),arrived.promise]),once(child,'exit').then(() => {throw new Error('Crash child exited before admission');}),timeout]);
    const ticket: unknown = message[0]; assert.ok(typeof ticket === 'object' && ticket !== null && 'workId' in ticket && typeof ticket.workId === 'string');
    child.kill('SIGKILL'); const [,signal] = await once(child,'exit'); assert.equal(signal,'SIGKILL'); server.closeAllConnections();
    app = await start(t,f); const key = app.packages[0]!.packageKey;
    const baseRequest = {packageKey:key,capability:scenario.capability,name:scenario.name};
    const instanceId = randomUUID(); await command(app.service,'open',{packageKey:key,instanceId});
    await assert.rejects(command(app.service,'start',{...baseRequest,instanceId,requestId:scenario.requestId,input:expand(scenario.input,base)}),{code:'plugin_background_work_unknown',outcome:'unknown'});
    await assert.rejects(command(app.service,'wait',{...baseRequest,workId:ticket.workId}),{code:'plugin_background_work_unknown',outcome:'unknown'});
    assert.equal(unexpected,false); assert.equal(requests,1,'recovery must not send another HTTP request');
    console.log(JSON.stringify({status:'passed',signal:'SIGKILL',httpRequests:requests,recovery:'unknown',samePackageProbe:scenario.probe !== undefined}));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child,'exit'); child.kill('SIGKILL'); await exited;
    }
    await app?.close(); server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve,reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(root,{recursive:true,force:true});
  }
}
